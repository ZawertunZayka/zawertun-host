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
use zawertun_static_service::{router, StaticRoot};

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
    drop(held.pop());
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
