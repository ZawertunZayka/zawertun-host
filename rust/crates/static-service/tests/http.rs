use axum::{
    body::Body,
    http::{Request, StatusCode},
};
use http_body_util::BodyExt;
use std::{
    fs::{self, File},
    os::unix::fs::symlink,
};
use tempfile::tempdir;
use tower::ServiceExt;
use zawertun_static_service::{router, ReaderLimits, StaticRoot};

#[test]
fn experimental_reader_limits_are_bounded_and_keep_safe_defaults() {
    let defaults = ReaderLimits::default();
    assert_eq!(
        (
            defaults.workers,
            defaults.queued,
            defaults.queue_timeout.as_millis()
        ),
        (4, 32, 1000)
    );
    for config in [
        ReaderLimits {
            workers: 0,
            ..defaults
        },
        ReaderLimits {
            workers: 17,
            ..defaults
        },
        ReaderLimits {
            queued: 257,
            ..defaults
        },
        ReaderLimits {
            queue_timeout: std::time::Duration::from_millis(49),
            ..defaults
        },
        ReaderLimits {
            queue_timeout: std::time::Duration::from_millis(5001),
            ..defaults
        },
    ] {
        assert!(config.validate().is_err());
    }
    assert!(ReaderLimits {
        workers: 16,
        queued: 256,
        queue_timeout: std::time::Duration::from_secs(5)
    }
    .validate()
    .is_ok());
}

const ID: &str = "123e4567-e89b-42d3-a456-426614174000";

#[tokio::test]
async fn streams_get_and_handles_head_through_the_unix_service_router() {
    let temp = tempdir().unwrap();
    let project = temp.path().join(ID);
    fs::create_dir(&project).unwrap();
    fs::write(project.join("index.html"), b"safe project content").unwrap();
    let app = router(StaticRoot::from_directory(File::open(temp.path()).unwrap()).unwrap());
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/public/{ID}/"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["content-type"],
        "text/html; charset=utf-8"
    );
    assert_eq!(response.headers()["content-length"], "20");
    assert_eq!(
        &response.into_body().collect().await.unwrap().to_bytes()[..],
        b"safe project content"
    );
    let response = app
        .oneshot(
            Request::builder()
                .method("HEAD")
                .uri(format!("/public/{ID}/"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-length"], "20");
    assert!(response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .is_empty());
}

#[tokio::test]
async fn denies_escapes_malformed_paths_and_unsupported_methods() {
    let temp = tempdir().unwrap();
    let project = temp.path().join(ID);
    fs::create_dir(&project).unwrap();
    fs::write(temp.path().join("secret.txt"), b"secret").unwrap();
    symlink(temp.path().join("secret.txt"), project.join("link")).unwrap();
    fs::hard_link(temp.path().join("secret.txt"), project.join("hard")).unwrap();
    let app = router(StaticRoot::from_directory(File::open(temp.path()).unwrap()).unwrap());
    for uri in [
        format!("/public/{ID}/%2e%2e/secret.txt"),
        format!("/public/{ID}/link"),
        format!("/public/{ID}/hard"),
        format!("/public/{ID}/%zz"),
        format!("/public/{ID}/%FF"),
        format!("/public/{ID}/.hidden"),
        "/public/123e4567-e89b-42d3-a456-42661417400A/file".to_string(),
    ] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/public/{ID}/"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
}

#[tokio::test]
async fn slow_streams_hold_their_slots_until_the_response_is_dropped() {
    let temp = tempdir().unwrap();
    let project = temp.path().join(ID);
    fs::create_dir(&project).unwrap();
    fs::write(project.join("index.html"), b"safe").unwrap();
    let app = router(StaticRoot::from_directory(File::open(temp.path()).unwrap()).unwrap());
    let mut held = Vec::new();
    for _ in 0..4 {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/public/{ID}/"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        held.push(response);
    }
    let mut queued = tokio::spawn(
        app.clone().oneshot(
            Request::builder()
                .uri(format!("/public/{ID}/"))
                .body(Body::empty())
                .unwrap(),
        ),
    );
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(25), &mut queued)
            .await
            .is_err()
    );
    drop(held.pop());
    let admitted = queued.await.unwrap().unwrap();
    assert_eq!(admitted.status(), StatusCode::OK);
}

#[tokio::test]
async fn bounded_queue_rejects_excess_and_timed_out_waiters_do_not_open_files() {
    let temp = tempdir().unwrap();
    let project = temp.path().join(ID);
    fs::create_dir(&project).unwrap();
    fs::write(project.join("index.html"), b"safe").unwrap();
    let app = router(StaticRoot::from_directory(File::open(temp.path()).unwrap()).unwrap());
    let mut held = Vec::new();
    for _ in 0..4 {
        held.push(
            app.clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/public/{ID}/"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap(),
        );
    }
    let mut waiting = Vec::new();
    for _ in 0..32 {
        waiting.push(tokio::spawn(
            app.clone().oneshot(
                Request::builder()
                    .uri(format!("/public/{ID}/"))
                    .body(Body::empty())
                    .unwrap(),
            ),
        ));
    }
    tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    let rejected = app
        .clone()
        .oneshot(
            Request::builder()
                .uri(format!("/public/{ID}/"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(rejected.status(), StatusCode::SERVICE_UNAVAILABLE);
    for task in waiting {
        assert_eq!(
            task.await.unwrap().unwrap().status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }
    let metrics = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/_metrics")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(metrics.status(), StatusCode::OK);
    let bytes = metrics.into_body().collect().await.unwrap().to_bytes();
    let counts: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let full = counts["queue_full"].as_u64().unwrap();
    let timed_out = counts["queue_wait_timeout"].as_u64().unwrap();
    assert!(full >= 1);
    assert_eq!(full + timed_out, 33);
    drop(held);
    let admitted = app
        .oneshot(
            Request::builder()
                .uri(format!("/public/{ID}/"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(admitted.status(), StatusCode::OK);
}

#[tokio::test]
async fn mounted_mode_never_serves_underlying_unmounted_project_directory() {
    let temp = tempdir().unwrap();
    let project = temp.path().join(ID);
    fs::create_dir(&project).unwrap();
    fs::write(project.join("index.html"), b"underlying host data").unwrap();
    let app = router(StaticRoot::from_mounted_directory(File::open(temp.path()).unwrap()).unwrap());
    let response = app
        .oneshot(
            Request::builder()
                .uri(format!("/public/{ID}/"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}
