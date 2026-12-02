use axum::{
    body::Body,
    extract::{OriginalUri, State},
    http::{header, Request, StatusCode},
    response::Response,
    Router,
};
use bollard::{Docker, API_DEFAULT_VERSION};
use http_body_util::BodyExt;
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tempfile::tempdir;
use tokio::{net::UnixListener, sync::Notify};
use tower::ServiceExt;
use zawertun_runtime_inspector::{router, Inspector};

const PROJECT: &str = "123e4567-e89b-42d3-a456-426614174000";
const OWNER: &str = "123e4567-e89b-42d3-a456-426614174001";
const OTHER: &str = "123e4567-e89b-42d3-a456-426614174002";

struct Fake {
    calls: AtomicUsize,
    response: String,
    wait: Option<Arc<Notify>>,
}
async fn docker(State(fake): State<Arc<Fake>>, OriginalUri(uri): OriginalUri) -> Response<Body> {
    fake.calls.fetch_add(1, Ordering::SeqCst);
    if let Some(wait) = &fake.wait {
        wait.notified().await;
    }
    if !uri
        .path()
        .ends_with(&format!("/containers/zh-p-{PROJECT}/json"))
    {
        return Response::builder().status(404).body(Body::empty()).unwrap();
    }
    Response::builder()
        .status(200)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(fake.response.clone()))
        .unwrap()
}
fn inspect(
    project_label: &str,
    owner_label: &str,
    name: &str,
    running: bool,
    status: &str,
) -> String {
    serde_json::json!({"Id":"a".repeat(64),"Name":name,
        "Config":{"Labels":{"zawertun.project":project_label,"zawertun.owner":owner_label},"Env":["SECRET=NEVER_EXPOSE"],"Hostname":"secret-host"},
        "State":{"Running":running,"Status":status,"ExitCode":0},
        "HostConfig":{"Binds":["/secret/host/path:/app"]},
        "NetworkSettings":{"Networks":{"private":{"IPAddress":"1.2.3.4"}}}
    }).to_string()
}
async fn fixture(
    response: String,
    wait: Option<Arc<Notify>>,
) -> (
    tempfile::TempDir,
    tokio::task::JoinHandle<()>,
    Arc<Fake>,
    Router,
) {
    let tmp = tempdir().unwrap();
    let sock = tmp.path().join("fake-docker.sock");
    let listener = UnixListener::bind(&sock).unwrap();
    let data = Arc::new(Fake {
        calls: AtomicUsize::new(0),
        response,
        wait,
    });
    let fake = Router::new().fallback(docker).with_state(data.clone());
    let handle = tokio::spawn(async move {
        axum::serve(listener, fake).await.unwrap();
    });
    let client = Docker::connect_with_unix(sock.to_str().unwrap(), 5, API_DEFAULT_VERSION).unwrap();
    (tmp, handle, data, router(Inspector::new(client)))
}
fn request(owner: &str) -> Request<Body> {
    Request::builder()
        .uri(format!("/v1/projects/{PROJECT}/owners/{owner}/state"))
        .body(Body::empty())
        .unwrap()
}
#[tokio::test]
async fn verified_project_is_minimally_projected_without_secrets_or_docker_access() {
    let (_tmp, handle, fake, app) = fixture(
        inspect(PROJECT, OWNER, &format!("/zh-p-{PROJECT}"), true, "running"),
        None,
    )
    .await;
    let response = app.clone().oneshot(request(OWNER)).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response.into_body().collect().await.unwrap().to_bytes();
    let text = std::str::from_utf8(&body).unwrap();
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
        serde_json::json!({"running":true,"status":"running","exit_code":0})
    );
    for private in ["SECRET", "secret-host", "/secret", "1.2.3.4", "aaaa"] {
        assert!(!text.contains(private));
    }
    assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
    handle.abort();
}
#[tokio::test]
async fn bad_identity_status_and_unrecognized_routes_fail_closed() {
    for (project_label, owner_label, name, running, status, expected) in [
        (
            OTHER,
            OWNER,
            format!("/zh-p-{PROJECT}"),
            true,
            "running",
            StatusCode::NOT_FOUND,
        ),
        (
            PROJECT,
            OTHER,
            format!("/zh-p-{PROJECT}"),
            true,
            "running",
            StatusCode::NOT_FOUND,
        ),
        (
            PROJECT,
            OWNER,
            format!("/zh-p-{OTHER}"),
            true,
            "running",
            StatusCode::NOT_FOUND,
        ),
        (
            PROJECT,
            OWNER,
            format!("/zh-p-{PROJECT}"),
            false,
            "running",
            StatusCode::SERVICE_UNAVAILABLE,
        ),
    ] {
        let (_tmp, handle, fake, app) = fixture(
            inspect(project_label, owner_label, &name, running, status),
            None,
        )
        .await;
        let response = app.clone().oneshot(request(OWNER)).await.unwrap();
        assert_eq!(response.status(), expected);
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
        let invalid = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/projects/../owners/x/state")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_ne!(invalid.status(), StatusCode::OK);
        let post = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/v1/projects/{PROJECT}/owners/{OWNER}/state"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
        handle.abort();
    }
}
#[tokio::test]
async fn unrelated_owner_is_not_returned_even_when_docker_inspection_succeeds() {
    let (_tmp, handle, _, app) = fixture(
        inspect(PROJECT, OWNER, &format!("/zh-p-{PROJECT}"), true, "running"),
        None,
    )
    .await;
    let response = app.oneshot(request(OTHER)).await.unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    handle.abort();
}
#[tokio::test]
async fn concurrent_inspections_are_bounded_and_excess_fails_closed() {
    let wait = Arc::new(Notify::new());
    let (_tmp, handle, fake, app) = fixture(
        inspect(PROJECT, OWNER, &format!("/zh-p-{PROJECT}"), true, "running"),
        Some(wait.clone()),
    )
    .await;
    let mut tasks = Vec::new();
    for _ in 0..8 {
        let app = app.clone();
        tasks.push(tokio::spawn(async move {
            app.oneshot(request(OWNER)).await.unwrap().status()
        }));
    }
    tokio::time::timeout(Duration::from_secs(3), async {
        while fake.calls.load(Ordering::SeqCst) < 8 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let overflow = app.oneshot(request(OWNER)).await.unwrap();
    assert_eq!(overflow.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(fake.calls.load(Ordering::SeqCst), 8);
    wait.notify_waiters();
    for task in tasks {
        assert_eq!(task.await.unwrap(), StatusCode::OK);
    }
    handle.abort();
}
