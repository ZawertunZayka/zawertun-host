//! Private backend-only desired-state API for an already recovered coordinator.
//!
//! This router is not authentication: bind it only to a private 0600 Unix socket
//! accessible to the trusted backend. The backend must authorize actor/owner
//! before forwarding. Never expose it through Caddy, a public TCP listener, or
//! to user runtimes. Accepted commands outlive HTTP cancellation. On a timeout
//! reload durable state/version; never retry the previous CAS blindly.
//!
//! Activity uses reserve -> start -> explicit complete. Tokens are allocated
//! before Docker admission so a lost start ACK cannot lose the server-side
//! permit. Active/starting records never expire on transport loss or a timer;
//! uncertain records require independent recovery. The backend must complete
//! only after the actual HTTP/SFTP/terminal/background operation has finished.
use crate::{
    activity::{BookError, Kind},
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
    routing::{get, post},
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
        .route(
            "/v1/projects/{project}/owners/{owner}/activity/reserve",
            post(reserve::<O, G, S>),
        )
        .route(
            "/v1/projects/{project}/owners/{owner}/activity/{token}/start",
            post(start_activity::<O, G, S>),
        )
        .route(
            "/v1/projects/{project}/owners/{owner}/activity/{token}",
            get(activity_status::<O, G, S>),
        )
        .route(
            "/v1/projects/{project}/owners/{owner}/activity/{token}/complete",
            post(complete_activity::<O, G, S>),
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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reservation {
    kind: Kind,
}
fn activity_error(error: BookError) -> Response {
    match error {
        BookError::Missing => failure(StatusCode::NOT_FOUND, "activity_not_found"),
        BookError::Full => failure(StatusCode::SERVICE_UNAVAILABLE, "activity_capacity"),
        BookError::InProgress => failure(StatusCode::CONFLICT, "activity_not_completed"),
    }
}
async fn reserve<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    State(commands): State<DurableCommands<O, G, S>>,
    Path((project, owner)): Path<(String, String)>,
    body: Result<Json<Reservation>, JsonRejection>,
) -> Response {
    let (Some(project), Some(owner)) = (identity(&project), identity(&owner)) else {
        return failure(StatusCode::NOT_FOUND, "project_not_found");
    };
    if let Err(error) = commands.validate_activity_target(owner, project).await {
        return command_error(error);
    }
    let kind = match body {
        Ok(Json(reservation)) => reservation.kind,
        Err(error) => {
            return failure(
                if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
                    StatusCode::PAYLOAD_TOO_LARGE
                } else {
                    StatusCode::BAD_REQUEST
                },
                "invalid_activity",
            )
        }
    };
    match commands.activity_book().reserve(owner, project, kind).await {
        Ok(view) => (StatusCode::CREATED, Json(view)).into_response(),
        Err(error) => activity_error(error),
    }
}
fn activity_identity(project: &str, owner: &str, token: &str) -> Option<(Uuid, Uuid, Uuid)> {
    Some((identity(project)?, identity(owner)?, identity(token)?))
}
async fn start_activity<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    State(commands): State<DurableCommands<O, G, S>>,
    Path((project, owner, token)): Path<(String, String, String)>,
) -> Response {
    let Some((project, owner, token)) = activity_identity(&project, &owner, &token) else {
        return failure(StatusCode::NOT_FOUND, "activity_not_found");
    };
    let book = commands.activity_book();
    match book.start(owner, project, token).await {
        Ok((view, launch, kind)) => {
            if launch {
                // No await between atomic Reserved->Starting and spawning the
                // owner task. Dropping this HTTP request cannot cancel it.
                tokio::spawn(async move {
                    let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
                    let result = loop {
                        let remaining =
                            deadline.saturating_duration_since(tokio::time::Instant::now());
                        if remaining.is_zero() {
                            break Err(true);
                        }
                        match commands.wake(owner, project, remaining).await {
                            Ok(()) => {
                                break commands
                                    .acquire(owner, project, kind.lease())
                                    .await
                                    // Wake has settled. A local refusal before
                                    // issuing a lease cannot have dispatched work.
                                    // Keep uncertain state fenced for recovery.
                                    .map_err(|error| {
                                        matches!(
                                            error,
                                            CommandError::NotFound
                                                | CommandError::Local(
                                                    ControlError::Busy
                                                        | ControlError::Disabled
                                                        | ControlError::CommandFenced
                                                        | ControlError::NotFound
                                                )
                                        )
                                    });
                            }
                            // These results guarantee this attempt made no Docker
                            // mutation. Never retry ambiguous outcomes.
                            Err(CommandError::Local(
                                ControlError::ResourceDenied | ControlError::Busy,
                            )) => {
                                tokio::time::sleep(Duration::from_secs(1).min(remaining)).await;
                            }
                            // QueueFull never admits this caller. QueueTimeout
                            // expires the job before the worker invokes it.
                            // The backend can acknowledge these rejections and
                            // release its slot. WaitTimeout is different: work
                            // may continue and still requires recovery.
                            Err(
                                CommandError::NotFound
                                | CommandError::Local(
                                    ControlError::Disabled
                                    | ControlError::NotFound
                                    | ControlError::QueueFull
                                    | ControlError::QueueTimeout,
                                ),
                            ) => break Err(true),
                            Err(_) => break Err(false),
                        }
                    };
                    book.finish(token, result).await;
                });
            }
            (StatusCode::ACCEPTED, Json(view)).into_response()
        }
        Err(error) => activity_error(error),
    }
}
async fn activity_status<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    State(commands): State<DurableCommands<O, G, S>>,
    Path((project, owner, token)): Path<(String, String, String)>,
) -> Response {
    let Some((project, owner, token)) = activity_identity(&project, &owner, &token) else {
        return failure(StatusCode::NOT_FOUND, "activity_not_found");
    };
    match commands.activity_book().status(owner, project, token).await {
        Ok(view) => Json(view).into_response(),
        Err(error) => activity_error(error),
    }
}
async fn complete_activity<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    State(commands): State<DurableCommands<O, G, S>>,
    Path((project, owner, token)): Path<(String, String, String)>,
) -> Response {
    let Some((project, owner, token)) = activity_identity(&project, &owner, &token) else {
        return failure(StatusCode::NOT_FOUND, "activity_not_found");
    };
    match commands
        .activity_book()
        .complete(owner, project, token)
        .await
    {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => activity_error(error),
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
    #[derive(Clone)]
    struct ActivityOperations {
        running: Arc<std::sync::atomic::AtomicBool>,
        refuse_next_lease: Arc<std::sync::atomic::AtomicBool>,
        starts: Arc<AtomicUsize>,
        stops: Arc<AtomicUsize>,
        gate: Arc<Semaphore>,
        entered: Arc<tokio::sync::Notify>,
    }
    impl StartGuard for ActivityOperations {
        async fn authorize_start(&self, _: Uuid, _: Uuid) -> Result<(), ControlError> {
            if self.running.load(Ordering::SeqCst)
                && self.refuse_next_lease.swap(false, Ordering::SeqCst)
            {
                return Err(ControlError::Busy);
            }
            Ok(())
        }
    }
    impl ContainerOperations for ActivityOperations {
        async fn inspect(&self, _: Uuid, _: Uuid) -> Result<ProjectState, ControlError> {
            let running = self.running.load(Ordering::SeqCst);
            Ok(ProjectState {
                running,
                status: if running { "running" } else { "exited" }.into(),
                exit_code: 0,
            })
        }
        async fn start(&self, _: Uuid) -> Result<(), ControlError> {
            self.starts.fetch_add(1, Ordering::SeqCst);
            self.entered.notify_one();
            self.gate.acquire().await.unwrap().forget();
            self.running.store(true, Ordering::SeqCst);
            Ok(())
        }
        async fn stop(&self, _: Uuid) -> Result<(), ControlError> {
            self.stops.fetch_add(1, Ordering::SeqCst);
            self.running.store(false, Ordering::SeqCst);
            Ok(())
        }
    }
    async fn activity_fixture() -> (
        tempfile::TempDir,
        ActivityOperations,
        DurableCommands<ActivityOperations, ActivityOperations, Store>,
    ) {
        activity_fixture_with_scheduler(Scheduler::new(1, 8, Duration::from_secs(2)).unwrap()).await
    }

    async fn activity_fixture_with_scheduler(
        scheduler: Scheduler,
    ) -> (
        tempfile::TempDir,
        ActivityOperations,
        DurableCommands<ActivityOperations, ActivityOperations, Store>,
    ) {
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
        let operations = ActivityOperations {
            running: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            refuse_next_lease: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            starts: Arc::new(AtomicUsize::new(0)),
            stops: Arc::new(AtomicUsize::new(0)),
            gate: Arc::new(Semaphore::new(0)),
            entered: Arc::new(tokio::sync::Notify::new()),
        };
        let controller = RuntimeControl::new(
            operations.clone(),
            scheduler,
            WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap(),
            operations.clone(),
        );
        controller
            .register(id(2), id(1), LocalDesired::Enabled)
            .await
            .unwrap();
        controller.reconcile(id(2), id(1)).await.unwrap();
        let commands = DurableCommands::new(controller, store, CommandConfig::default())
            .await
            .unwrap();
        (directory, operations, commands)
    }

    async fn start_http(app: &Router) -> Uuid {
        let response = app
            .clone()
            .oneshot(request(
                "activity/reserve",
                r#"{"kind":"http"}"#.to_owned(),
                Some(42),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let value: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        let token = Uuid::parse_str(value["token"].as_str().unwrap()).unwrap();
        let response = app
            .clone()
            .oneshot(request(
                &format!("activity/{token}/start"),
                String::new(),
                Some(42),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::ACCEPTED);
        token
    }

    async fn settled(book: &crate::activity::ActivityBook, token: Uuid) -> &'static str {
        for _ in 0..65 {
            let state = book
                .status(id(2), id(1), token)
                .await
                .unwrap_or_else(|_| panic!("missing token"))
                .state;
            if state != "starting" {
                return state;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        panic!("start never settled")
    }

    #[tokio::test(start_paused = true)]
    async fn refused_lease_after_confirmed_wake_can_be_acknowledged() {
        let (_directory, operations, commands) = activity_fixture().await;
        let book = commands.activity_book();
        let app = router(commands, 42);
        operations.gate.add_permits(1);
        operations.refuse_next_lease.store(true, Ordering::SeqCst);
        let token = start_http(&app).await;
        assert_eq!(settled(&book, token).await, "rejected");
        assert!(book.complete(id(2), id(1), token).await.is_ok());
        let next = start_http(&app).await;
        assert_eq!(settled(&book, next).await, "active");
        assert!(book.complete(id(2), id(1), next).await.is_ok());
        assert_eq!(operations.starts.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn queue_full_rejects_activity_without_losing_slots() {
        check_queue_rejection(0).await;
    }

    #[tokio::test(start_paused = true)]
    async fn queue_expiration_rejects_activity_without_losing_slots() {
        check_queue_rejection(1).await;
    }

    async fn check_queue_rejection(backlog: usize) {
        let scheduler = Scheduler::new(1, backlog, Duration::from_secs(2)).unwrap();
        let (_directory, operations, commands) =
            activity_fixture_with_scheduler(scheduler.clone()).await;
        let book = commands.activity_book();
        let app = router(commands, 42);
        let (entered, started) = tokio::sync::oneshot::channel();
        let (finish, done) = tokio::sync::oneshot::channel();
        let occupied = tokio::spawn(async move {
            scheduler
                .start_for(
                    id(3),
                    id(4),
                    Duration::from_secs(3600),
                    move || async move {
                        entered.send(()).unwrap();
                        done.await.unwrap();
                        Ok(())
                    },
                )
                .await
        });
        started.await.unwrap();
        // More than the 16 slots available to one project.
        for _ in 0..20 {
            let token = start_http(&app).await;
            assert_eq!(settled(&book, token).await, "rejected");
            let response = app
                .clone()
                .oneshot(request(
                    &format!("activity/{token}/complete"),
                    String::new(),
                    Some(42),
                ))
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::NO_CONTENT);
        }
        assert_eq!(operations.starts.load(Ordering::SeqCst), 0);
        finish.send(()).unwrap();
        occupied.await.unwrap().unwrap();
        operations.gate.add_permits(1);
        let token = start_http(&app).await;
        assert_eq!(settled(&book, token).await, "active");
        assert_eq!(operations.starts.load(Ordering::SeqCst), 1);
        assert!(book.complete(id(2), id(1), token).await.is_ok());
    }

    #[tokio::test(start_paused = true)]
    async fn caller_timeout_after_worker_start_still_requires_recovery() {
        let (_directory, operations, commands) = activity_fixture().await;
        let book = commands.activity_book();
        let app = router(commands, 42);
        let token = start_http(&app).await;
        operations.entered.notified().await;
        assert_eq!(settled(&book, token).await, "failed");
        assert!(matches!(
            book.complete(id(2), id(1), token).await,
            Err(BookError::InProgress)
        ));
        operations.gate.add_permits(1);
    }

    #[tokio::test]
    #[ignore = "requires Node and backend dependencies, run explicitly by Unix integration CI"]
    async fn backend_activity_over_unix() {
        let (directory, operations, commands) = activity_fixture().await;
        operations.gate.add_permits(1);
        let path = directory.path().join("control.sock");
        let listener = UnixListener::bind(&path).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        let app = router(commands.clone(), unsafe { libc::geteuid() });
        let server = tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<UnixPeer>(),
            )
            .await
            .unwrap()
        });
        let result = tokio::task::spawn_blocking(move || {
            std::process::Command::new("timeout")
                .current_dir(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../apps/backend"
                ))
                .args([
                    "30",
                    "node",
                    "--import",
                    "tsx",
                    "test/runtimeActivity.integration.ts",
                ])
                .arg(path)
                .arg(id(1).to_string())
                .arg(id(2).to_string())
                .status()
                .unwrap()
        })
        .await
        .unwrap();
        server.abort();
        assert!(result.success());
        assert_eq!(operations.starts.load(Ordering::SeqCst), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn remote_activity_survives_lost_ack_router_drop_and_blocks_manual_drain() {
        let (_directory, operations, commands) = activity_fixture().await;
        let mut supervisor = commands
            .idle_supervisor(crate::supervisor::SupervisorConfig::default())
            .unwrap();
        let weak_book = Arc::downgrade(&commands.activity_book());
        let app = router(commands.clone(), 42);
        let response = app
            .clone()
            .oneshot(request(
                "activity/reserve",
                r#"{"kind":"http"}"#.to_owned(),
                Some(42),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let value: serde_json::Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        let token = Uuid::parse_str(value["token"].as_str().unwrap()).unwrap();
        let start = format!("activity/{token}/start");
        let (first, second) = tokio::join!(
            app.clone()
                .oneshot(request(&start, String::new(), Some(42))),
            app.clone()
                .oneshot(request(&start, String::new(), Some(42)))
        );
        assert_eq!(first.unwrap().status(), StatusCode::ACCEPTED);
        assert_eq!(second.unwrap().status(), StatusCode::ACCEPTED);
        operations.entered.notified().await;
        assert_eq!(operations.starts.load(Ordering::SeqCst), 1);
        let complete = format!("activity/{token}/complete");
        assert_eq!(
            app.clone()
                .oneshot(request(&complete, String::new(), Some(42)))
                .await
                .unwrap()
                .status(),
            StatusCode::CONFLICT
        );
        operations.gate.add_permits(1);
        for _ in 0..30 {
            if commands
                .activity_book()
                .status(id(2), id(1), token)
                .await
                .unwrap_or_else(|_| panic!("status"))
                .state
                == "active"
            {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(
            commands
                .activity_book()
                .status(id(2), id(1), token)
                .await
                .unwrap_or_else(|_| panic!("status"))
                .state,
            "active"
        );
        tokio::time::advance(Duration::from_secs(3600)).await;
        let stopped = app
            .clone()
            .oneshot(request("stop", body(0), Some(42)))
            .await
            .unwrap();
        assert_eq!(stopped.status(), StatusCode::OK);
        assert!(
            std::str::from_utf8(&to_bytes(stopped.into_body(), 4096).await.unwrap())
                .unwrap()
                .contains("draining")
        );
        drop(app);
        drop(commands);
        let book = weak_book
            .upgrade()
            .expect("supervisor must retain the activity book");
        assert_eq!(
            book.status(id(2), id(1), token)
                .await
                .unwrap_or_else(|_| panic!("status"))
                .state,
            "active"
        );
        supervisor.sweep().await;
        assert_eq!(operations.stops.load(Ordering::SeqCst), 0);
        assert!(book.complete(id(2), id(1), token).await.is_ok());
        supervisor.sweep().await;
        assert_eq!(operations.stops.load(Ordering::SeqCst), 1);
        assert!(matches!(
            book.start(id(2), id(1), token).await,
            Err(BookError::Missing)
        ));
    }
    #[tokio::test]
    async fn manual_stop_rejects_activity_before_reserving_capacity() {
        let (_directory, app, _store, scheduler) = lab().await;
        let stopped = app
            .clone()
            .oneshot(request("stop", body(0), Some(42)))
            .await
            .unwrap();
        assert_eq!(stopped.status(), StatusCode::OK);
        let reserved = app
            .oneshot(request(
                "activity/reserve",
                r#"{"kind":"http"}"#.to_owned(),
                Some(42),
            ))
            .await
            .unwrap();
        assert_eq!(reserved.status(), StatusCode::FORBIDDEN);
        assert_eq!(scheduler.pending().await, 0);
    }
}
