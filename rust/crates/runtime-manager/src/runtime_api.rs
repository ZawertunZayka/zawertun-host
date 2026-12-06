//! Private backend-only desired-state API for an already recovered coordinator.
//!
//! This router is not authentication: bind it only to a private 0600 Unix socket
//! accessible to the trusted backend. The backend must authorize actor/owner
//! before forwarding. Never expose it through Caddy, a public TCP listener, or
//! to user runtimes. Accepted commands outlive HTTP cancellation. On a timeout
//! reload durable state/version; never retry the previous CAS blindly.
//!
//! No wake/lease endpoint is exposed: a detached token is not evidence that an
//! HTTP, SFTP, terminal or background operation has actually finished.
use crate::{
    commands::{Application, CommandError, DesiredStore, DurableCommands},
    control::{ContainerOperations, ControlError},
    intent::StartGuard,
};
use axum::{
    extract::{
        connect_info::Connected, rejection::JsonRejection, ConnectInfo, DefaultBodyLimit, Path,
        Request, State,
    },
    http::{header, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{sync::Arc, time::Duration};
use tokio::{net::UnixListener, sync::Semaphore, time::timeout};
use uuid::Uuid;
use zawertun_runtime_store::{Desired, Error as StoreError, Version};

/// Populated by `into_make_service_with_connect_info::<UnixPeer>()` only for
/// an actual Unix listener. Missing credentials fail closed, including if this
/// router is accidentally served on TCP without the required Unix adapter.
#[derive(Clone, Copy)]
pub struct UnixPeer {
    uid: Option<u32>,
}
impl Connected<axum::serve::IncomingStream<'_, UnixListener>> for UnixPeer {
    fn connect_info(stream: axum::serve::IncomingStream<'_, UnixListener>) -> Self {
        Self {
            uid: stream.io().peer_cred().ok().map(|peer| peer.uid()),
        }
    }
}
#[derive(Clone)]
struct Admission {
    slots: Arc<Semaphore>,
    backend_uid: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Command {
    actor: String,
    epoch: String,
    revision: i64,
}
#[derive(Serialize)]
struct Applied {
    epoch: Uuid,
    revision: i64,
    desired: &'static str,
    application: &'static str,
}
#[derive(Serialize)]
struct ErrorBody {
    error: &'static str,
}
fn failure(status: StatusCode, error: &'static str) -> Response {
    let mut response = (status, Json(ErrorBody { error })).into_response();
    if status == StatusCode::SERVICE_UNAVAILABLE || status == StatusCode::TOO_MANY_REQUESTS {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, "1".parse().unwrap());
    }
    response
}
fn identity(value: &str) -> Option<Uuid> {
    let id = Uuid::parse_str(value).ok()?;
    (!id.is_nil() && id.to_string() == value).then_some(id)
}
fn command_error(error: CommandError) -> Response {
    let (status, code) = match error {
        CommandError::InvalidIdentity => (StatusCode::BAD_REQUEST, "invalid_command"),
        CommandError::NotFound | CommandError::Persistence(StoreError::NotFound) => {
            (StatusCode::NOT_FOUND, "project_not_found")
        }
        CommandError::Busy | CommandError::Local(ControlError::Busy | ControlError::QueueFull) => {
            (StatusCode::SERVICE_UNAVAILABLE, "runtime_busy")
        }
        CommandError::Persistence(StoreError::StaleVersion) => {
            (StatusCode::CONFLICT, "stale_version")
        }
        CommandError::Persistence(StoreError::AccountBlocked)
        | CommandError::Local(ControlError::Disabled) => (StatusCode::FORBIDDEN, "account_blocked"),
        CommandError::WaitTimeout | CommandError::PersistenceTimeout => {
            (StatusCode::GATEWAY_TIMEOUT, "outcome_unconfirmed")
        }
        _ => (StatusCode::SERVICE_UNAVAILABLE, "recovery_required"),
    };
    failure(status, code)
}

/// Construct only after complete fleet verification, exclusive writer handoff
/// and independent session quiescence. It does not activate or recover runtime.
pub fn router<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    commands: DurableCommands<O, G, S>,
    backend_uid: u32,
) -> Router {
    Router::new()
        .route(
            "/v1/projects/{project}/owners/{owner}/enable",
            post(enable::<O, G, S>),
        )
        .route(
            "/v1/projects/{project}/owners/{owner}/stop",
            post(stop::<O, G, S>),
        )
        .fallback(|| async { failure(StatusCode::NOT_FOUND, "route_not_found") })
        .with_state(commands)
        .layer(DefaultBodyLimit::max(4096))
        .layer(middleware::from_fn_with_state(
            Admission {
                slots: Arc::new(Semaphore::new(32)),
                backend_uid,
            },
            bounded,
        ))
}
async fn bounded(State(admission): State<Admission>, request: Request, next: Next) -> Response {
    let allowed = request
        .extensions()
        .get::<ConnectInfo<UnixPeer>>()
        .is_some_and(|peer| peer.0.uid == Some(admission.backend_uid));
    let mut response = if !allowed {
        failure(StatusCode::FORBIDDEN, "untrusted_peer")
    } else if let Ok(_slot) = admission.slots.try_acquire_owned() {
        match timeout(Duration::from_secs(15), next.run(request)).await {
            Ok(response) => response,
            Err(_) => failure(StatusCode::GATEWAY_TIMEOUT, "outcome_unconfirmed"),
        }
    } else {
        failure(StatusCode::SERVICE_UNAVAILABLE, "runtime_busy")
    };
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}
async fn enable<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    State(commands): State<DurableCommands<O, G, S>>,
    Path((project, owner)): Path<(String, String)>,
    body: Result<Json<Command>, JsonRejection>,
) -> Response {
    apply(commands, project, owner, body, Desired::Enabled).await
}
async fn stop<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    State(commands): State<DurableCommands<O, G, S>>,
    Path((project, owner)): Path<(String, String)>,
    body: Result<Json<Command>, JsonRejection>,
) -> Response {
    apply(commands, project, owner, body, Desired::ManualStopped).await
}
async fn apply<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    commands: DurableCommands<O, G, S>,
    project: String,
    owner: String,
    body: Result<Json<Command>, JsonRejection>,
    target: Desired,
) -> Response {
    let (Some(project), Some(owner)) = (identity(&project), identity(&owner)) else {
        return failure(StatusCode::NOT_FOUND, "project_not_found");
    };
    let body = match body {
        Ok(Json(body)) => body,
        Err(error) => {
            return failure(
                if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
                    StatusCode::PAYLOAD_TOO_LARGE
                } else {
                    StatusCode::BAD_REQUEST
                },
                "invalid_command",
            )
        }
    };
    let (Some(actor), Some(epoch)) = (identity(&body.actor), identity(&body.epoch)) else {
        return failure(StatusCode::BAD_REQUEST, "invalid_command");
    };
    match commands
        .set_desired(
            owner,
            actor,
            project,
            Version {
                epoch,
                revision: body.revision,
            },
            target,
            Duration::from_secs(10),
        )
        .await
    {
        Ok(result) => Json(Applied {
            epoch: result.intent.version.epoch,
            revision: result.intent.version.revision,
            desired: match result.intent.desired {
                Desired::Enabled => "enabled",
                Desired::ManualStopped => "manual_stopped",
            },
            application: match result.application {
                Application::Enabled => "enabled",
                Application::Stopped => "stopped",
                Application::Draining => "draining",
            },
        })
        .into_response(),
        Err(error) => command_error(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        commands::CommandConfig, control::RuntimeControl, writer_lock::WriterLock, ProjectState,
    };
    use axum::{
        body::{to_bytes, Body},
        http::Request,
    };
    use std::{
        fs::File,
        os::unix::fs::PermissionsExt,
        sync::{
            atomic::{AtomicUsize, Ordering},
            Mutex,
        },
    };
    use tower::ServiceExt;
    use zawertun_project_lifecycle::Desired as LocalDesired;
    use zawertun_runtime_store::Intent;
    use zawertun_scheduler::Scheduler;

    fn id(value: u128) -> Uuid {
        Uuid::from_u128(value)
    }
    #[derive(Clone)]
    struct Store(Arc<Mutex<Intent>>, Arc<AtomicUsize>);
    impl DesiredStore for Store {
        async fn compare_set(
            &self,
            project: Uuid,
            owner: Uuid,
            actor: Uuid,
            expected: Version,
            target: Desired,
        ) -> Result<Intent, StoreError> {
            self.1.fetch_add(1, Ordering::SeqCst);
            let mut row = self.0.lock().unwrap();
            if row.project != project || row.owner != owner || actor != owner {
                return Err(StoreError::NotFound);
            }
            if row.version != expected {
                return Err(StoreError::StaleVersion);
            }
            if row.desired != target {
                row.desired = target;
                row.version.revision += 1;
            }
            Ok(*row)
        }
    }
    impl StartGuard for Store {
        async fn authorize_start(&self, _: Uuid, _: Uuid) -> Result<(), ControlError> {
            Ok(())
        }
    }
    #[derive(Clone)]
    struct Operations;
    impl ContainerOperations for Operations {
        async fn inspect(&self, _: Uuid, _: Uuid) -> Result<ProjectState, ControlError> {
            Ok(ProjectState {
                running: false,
                status: "exited".into(),
                exit_code: 0,
            })
        }
        async fn start(&self, _: Uuid) -> Result<(), ControlError> {
            panic!("enable must not start Docker")
        }
        async fn stop(&self, _: Uuid) -> Result<(), ControlError> {
            Ok(())
        }
    }
    async fn lab() -> (tempfile::TempDir, Router, Store, Scheduler) {
        lab_with_uid(42).await
    }
    async fn lab_with_uid(backend_uid: u32) -> (tempfile::TempDir, Router, Store, Scheduler) {
        let directory = tempfile::tempdir().unwrap();
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let store = Store(
            Arc::new(Mutex::new(Intent {
                project: id(1),
                owner: id(2),
                desired: Desired::Enabled,
                version: Version {
                    epoch: id(3),
                    revision: 0,
                },
                eligible: true,
            })),
            Arc::new(AtomicUsize::new(0)),
        );
        let scheduler = Scheduler::new(1, 8, Duration::from_secs(2)).unwrap();
        let controller = RuntimeControl::new(
            Operations,
            scheduler.clone(),
            WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap(),
            store.clone(),
        );
        controller
            .register(id(2), id(1), LocalDesired::Enabled)
            .await
            .unwrap();
        controller.reconcile(id(2), id(1)).await.unwrap();
        let commands = DurableCommands::new(controller, store.clone(), CommandConfig::default())
            .await
            .unwrap();
        (directory, router(commands, backend_uid), store, scheduler)
    }
    fn request(action: &str, body: String, peer: Option<u32>) -> Request<Body> {
        let mut request = Request::builder()
            .method("POST")
            .uri(format!("/v1/projects/{}/owners/{}/{action}", id(1), id(2)))
            .header("content-type", "application/json")
            .body(Body::from(body))
            .unwrap();
        if let Some(uid) = peer {
            request
                .extensions_mut()
                .insert(ConnectInfo(UnixPeer { uid: Some(uid) }));
        }
        request
    }
    fn body(revision: i64) -> String {
        format!(
            r#"{{"actor":"{}","epoch":"{}","revision":{revision}}}"#,
            id(2),
            id(3)
        )
    }
    #[tokio::test]
    async fn exact_unix_peer_is_required_before_any_command() {
        let (_directory, app, store, scheduler) = lab().await;
        for peer in [None, Some(0), Some(43)] {
            let mut req = request("stop", body(0), peer);
            req.headers_mut()
                .insert("x-backend-uid", "42".parse().unwrap());
            let response = app.clone().oneshot(req).await.unwrap();
            assert_eq!(response.status(), StatusCode::FORBIDDEN);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
        assert_eq!(store.1.load(Ordering::SeqCst), 0);
        drop(scheduler);
    }
    #[tokio::test]
    async fn manual_commands_use_cas_and_enable_never_starts_docker() {
        let (_directory, app, store, scheduler) = lab().await;
        let response = app
            .clone()
            .oneshot(request("stop", body(0), Some(42)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
        assert!(std::str::from_utf8(&bytes)
            .unwrap()
            .contains("manual_stopped"));
        let response = app
            .clone()
            .oneshot(request("enable", body(0), Some(42)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let response = app
            .oneshot(request("enable", body(1), Some(42)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(store.0.lock().unwrap().desired, Desired::Enabled);
        drop(scheduler);
    }
    #[tokio::test]
    async fn malformed_unknown_and_oversized_payloads_cannot_reach_store() {
        let (_directory, app, store, scheduler) = lab().await;
        for payload in [
            "not-json".to_owned(),
            body(-1),
            body(0).replace("\"revision\":0", "\"revision\":0,\"command\":\"exec\""),
            body(0).replace(&id(3).to_string(), &Uuid::nil().to_string()),
        ] {
            let response = app
                .clone()
                .oneshot(request("stop", payload, Some(42)))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        }
        let response = app
            .clone()
            .oneshot(request("stop", "x".repeat(4097), Some(42)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let response = app
            .oneshot(request("wake", body(0), Some(42)))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(store.1.load(Ordering::SeqCst), 0);
        drop(scheduler);
    }
    #[tokio::test]
    async fn foreign_owner_is_rejected_without_database_or_docker_calls() {
        let (_directory, app, store, scheduler) = lab().await;
        let mut req = request("stop", body(0), Some(42));
        *req.uri_mut() = format!("/v1/projects/{}/owners/{}/stop", id(1), id(4))
            .parse()
            .unwrap();
        let response = app.oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(store.1.load(Ordering::SeqCst), 0);
        drop(scheduler);
    }
    #[tokio::test(start_paused = true)]
    async fn slow_requests_are_bounded_and_slots_recover_after_deadline() {
        let admission = Admission {
            slots: Arc::new(Semaphore::new(1)),
            backend_uid: 42,
        };
        let app = Router::new()
            .route(
                "/hold",
                post(|| async {
                    std::future::pending::<()>().await;
                }),
            )
            .layer(middleware::from_fn_with_state(admission.clone(), bounded));
        let held = || {
            let mut req = Request::builder()
                .method("POST")
                .uri("/hold")
                .body(Body::empty())
                .unwrap();
            req.extensions_mut()
                .insert(ConnectInfo(UnixPeer { uid: Some(42) }));
            req
        };
        let worker = tokio::spawn(app.clone().oneshot(held()));
        tokio::task::yield_now().await;
        assert_eq!(admission.slots.available_permits(), 0);
        let rejected = app.oneshot(held()).await.unwrap();
        assert_eq!(rejected.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(rejected.headers()[header::RETRY_AFTER], "1");
        tokio::time::advance(Duration::from_secs(16)).await;
        assert_eq!(
            worker.await.unwrap().unwrap().status(),
            StatusCode::GATEWAY_TIMEOUT
        );
        assert_eq!(admission.slots.available_permits(), 1);
    }
    #[tokio::test]
    async fn actual_unix_listener_supplies_kernel_peer_credentials() {
        use std::future::IntoFuture;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (_directory, app, store, scheduler) = lab_with_uid(unsafe { libc::geteuid() }).await;
        let socket = _directory.path().join("runtime.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let server = tokio::spawn(
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<UnixPeer>(),
            )
            .into_future(),
        );
        let mut connection = tokio::net::UnixStream::connect(&socket).await.unwrap();
        let payload = body(0);
        let wire = format!("POST /v1/projects/{}/owners/{}/stop HTTP/1.1\r\nHost: local\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", id(1), id(2), payload.len(), payload);
        connection.write_all(wire.as_bytes()).await.unwrap();
        let mut response = Vec::new();
        timeout(
            Duration::from_secs(2),
            connection.read_to_end(&mut response),
        )
        .await
        .unwrap()
        .unwrap();
        assert!(response.starts_with(b"HTTP/1.1 200 OK\r\n"));
        assert_eq!(store.1.load(Ordering::SeqCst), 1);
        server.abort();
        let _ = server.await;
        drop(scheduler);
    }
}
