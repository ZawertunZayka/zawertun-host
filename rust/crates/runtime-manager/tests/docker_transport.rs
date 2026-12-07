//! Captures actual HTTP request targets on a fake Unix daemon. No real Docker.
use axum::{
    extract::{OriginalUri, State},
    http::{Method, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use bollard::query_parameters::{ListContainersOptionsBuilder, StopContainerOptionsBuilder};
use serde_json::json;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tempfile::tempdir;
use zawertun_runtime_inspector::docker_transport::{connect_with_pinned_api, TransportError};

#[derive(Clone)]
struct Daemon {
    version: serde_json::Value,
    requests: Arc<Mutex<Vec<(Method, String)>>>,
}
async fn request(
    State(daemon): State<Daemon>,
    method: Method,
    OriginalUri(uri): OriginalUri,
) -> Response {
    daemon
        .requests
        .lock()
        .unwrap()
        .push((method.clone(), uri.to_string()));
    if method == Method::GET && uri.path() == "/version" {
        return Json(daemon.version).into_response();
    }
    if method == Method::GET && uri.path().ends_with("/containers/json") {
        return Json(json!([])).into_response();
    }
    if method == Method::POST && uri.path().ends_with("/stop") {
        return StatusCode::NO_CONTENT.into_response();
    }
    StatusCode::BAD_REQUEST.into_response()
}
async fn capture(minimum: &str, maximum: &str, selected: u16) {
    let root = tempdir().unwrap();
    let socket = root.path().join("docker.sock");
    let listener = tokio::net::UnixListener::bind(&socket).unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let app = Router::new().fallback(request).with_state(Daemon {
        version: json!({"MinAPIVersion":minimum,"ApiVersion":maximum}),
        requests: requests.clone(),
    });
    let (shutdown, rx) = tokio::sync::oneshot::channel::<()>();
    let server = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = rx.await;
            })
            .await
            .unwrap();
    });
    let docker = connect_with_pinned_api(socket.to_str().unwrap(), 2)
        .await
        .unwrap();
    docker
        .list_containers(Some(
            ListContainersOptionsBuilder::default()
                .all(true)
                .limit(2)
                .build(),
        ))
        .await
        .unwrap();
    docker
        .clone()
        .with_timeout(Duration::from_secs(2))
        .stop_container(
            "abcdef",
            Some(
                StopContainerOptionsBuilder::default()
                    .t(10)
                    .signal("SIGTERM")
                    .build(),
            ),
        )
        .await
        .unwrap();
    let captured = requests.lock().unwrap().clone();
    assert_eq!(captured.len(), 3);
    assert_eq!(captured[0], (Method::GET, "/version".into()));
    let (path, query) = captured[1].1.split_once('?').unwrap();
    assert_eq!(path, format!("/v1.{selected}/containers/json"));
    assert!(query.split('&').any(|v| v == "all=true"));
    assert!(query.split('&').any(|v| v == "limit=2"));
    assert_eq!(captured[2].0, Method::POST);
    let (path, query) = captured[2].1.split_once('?').unwrap();
    assert_eq!(path, format!("/v1.{selected}/containers/abcdef/stop"));
    assert!(query.split('&').any(|v| v == "t=10"));
    assert!(query.split('&').any(|v| v == "signal=SIGTERM"));
    drop(docker);
    let _ = shutdown.send(());
    tokio::time::timeout(Duration::from_secs(3), server)
        .await
        .unwrap()
        .unwrap();
}
#[tokio::test]
async fn actual_wire_uses_supported_daemon_version_and_preserves_query_after_clone_timeout() {
    capture("1.24", "1.48", 48).await;
}
#[tokio::test]
async fn future_daemon_is_capped_to_explicit_supported_wire_ceiling() {
    capture("1.44", "1.99", 53).await;
}
#[tokio::test]
async fn incompatible_daemon_only_receives_read_only_handshake_and_no_mutable_client() {
    for (minimum, maximum) in [("1.24", "1.43"), ("1.54", "1.99"), ("2.44", "2.48")] {
        let root = tempdir().unwrap();
        let socket = root.path().join("docker.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let app = Router::new().fallback(request).with_state(Daemon {
            version: json!({"MinAPIVersion":minimum,"ApiVersion":maximum}),
            requests: requests.clone(),
        });
        let (shutdown, rx) = tokio::sync::oneshot::channel::<()>();
        let server = tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = rx.await;
                })
                .await
                .unwrap();
        });
        assert!(matches!(
            connect_with_pinned_api(socket.to_str().unwrap(), 2).await,
            Err(TransportError::Incompatible)
        ));
        assert_eq!(
            *requests.lock().unwrap(),
            vec![(Method::GET, "/version".into())]
        );
        let _ = shutdown.send(());
        tokio::time::timeout(Duration::from_secs(3), server)
            .await
            .unwrap()
            .unwrap();
    }
}
