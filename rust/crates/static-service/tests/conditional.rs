use axum::{
    body::Body,
    http::{Request, StatusCode},
    Router,
};
use http_body_util::BodyExt;
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
};
use tempfile::{tempdir, TempDir};
use tower::ServiceExt;
use zawertun_static_service::{router, ReaderLimits, StaticRoot};

const ID: &str = "123e4567-e89b-42d3-a456-426614174000";
fn fixture(contents: &[u8]) -> (TempDir, Router) {
    let temp = tempdir().unwrap();
    let project = temp.path().join(ID);
    fs::create_dir(&project).unwrap();
    fs::write(project.join("index.html"), contents).unwrap();
    let app = router(StaticRoot::from_directory(File::open(temp.path()).unwrap()).unwrap());
    (temp, app)
}
fn request(method: &str, headers: &[(&str, &str)]) -> Request<Body> {
    let mut request = Request::builder()
        .method(method)
        .uri(format!("/public/{ID}/index.html"));
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    request.body(Body::empty()).unwrap()
}

#[tokio::test]
async fn byte_ranges_stream_only_selected_descriptor_bytes() {
    let (_temp, app) = fixture(b"0123456789");
    for (range, expected, content_range) in [
        ("bytes=2-5", "2345", "bytes 2-5/10"),
        ("bytes=7-", "789", "bytes 7-9/10"),
        ("bytes=-3", "789", "bytes 7-9/10"),
        ("bytes=8-999", "89", "bytes 8-9/10"),
        ("bytes=-999", "0123456789", "bytes 0-9/10"),
        (
            "bytes=0-18446744073709551616000",
            "0123456789",
            "bytes 0-9/10",
        ),
    ] {
        let response = app
            .clone()
            .oneshot(request("GET", &[("range", range)]))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT, "{range}");
        assert_eq!(response.headers()["content-range"], content_range);
        assert_eq!(response.headers()["accept-ranges"], "bytes");
        assert_eq!(
            response.headers()["content-length"],
            expected.len().to_string()
        );
        assert_eq!(
            response.into_body().collect().await.unwrap().to_bytes(),
            expected
        );
    }
}

#[tokio::test]
async fn unsatisfiable_ranges_are_416_while_malformed_and_multipart_are_ignored() {
    let (_temp, app) = fixture(b"0123456789");
    for range in [
        "bytes=10-",
        "bytes=99-100",
        "bytes=-0",
        "bytes=18446744073709551616000-",
    ] {
        let response = app
            .clone()
            .oneshot(request("GET", &[("range", range)]))
            .await
            .unwrap();
        assert_eq!(
            response.status(),
            StatusCode::RANGE_NOT_SATISFIABLE,
            "{range}"
        );
        assert_eq!(response.headers()["content-range"], "bytes */10");
        assert!(response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .is_empty());
    }
    for range in [
        "bytes=5-3",
        "bytes=one-two",
        "bytes=0-1,4-5",
        "items=0-1",
        "bytes=",
        "bytes=--1",
    ] {
        let response = app
            .clone()
            .oneshot(request("GET", &[("range", range)]))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{range}");
        assert!(!response.headers().contains_key("content-range"));
        assert_eq!(
            response.into_body().collect().await.unwrap().to_bytes(),
            "0123456789"
        );
    }
}

#[tokio::test]
async fn empty_file_ranges_and_head_follow_get_only_range_semantics() {
    let (_temp, empty) = fixture(b"");
    let response = empty
        .oneshot(request("GET", &[("range", "bytes=0-")]))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(response.headers()["content-range"], "bytes */0");
    let (_temp, app) = fixture(b"0123456789");
    let response = app
        .oneshot(request("HEAD", &[("range", "bytes=2-5")]))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-length"], "10");
    assert!(response.headers().contains_key("etag"));
    assert!(response.headers().contains_key("last-modified"));
    assert!(!response.headers().contains_key("content-range"));
    assert!(response
        .into_body()
        .collect()
        .await
        .unwrap()
        .to_bytes()
        .is_empty());
}

#[tokio::test]
async fn etag_validators_precede_date_and_range_and_support_weak_lists_and_wildcard() {
    let (_temp, app) = fixture(b"0123456789");
    let first = app.clone().oneshot(request("HEAD", &[])).await.unwrap();
    let etag = first.headers()["etag"].to_str().unwrap().to_owned();
    let date = first.headers()["last-modified"]
        .to_str()
        .unwrap()
        .to_owned();
    assert!(etag.starts_with("W/\""));
    let strong = etag.strip_prefix("W/").unwrap();
    for supplied in [
        etag.clone(),
        strong.into(),
        format!("\"other,tag\", {etag}"),
        "*".into(),
    ] {
        let response = app
            .clone()
            .oneshot(request(
                "GET",
                &[("if-none-match", &supplied), ("range", "bytes=2-5")],
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(response.headers()["etag"], etag);
        assert_eq!(response.headers()["last-modified"], date);
        assert!(!response.headers().contains_key("content-range"));
        assert_eq!(response.headers()["content-length"], "10");
        assert!(response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .is_empty());
    }
    for supplied in ["\"different\"", "broken", "\"different\","] {
        let response = app
            .clone()
            .oneshot(request(
                "GET",
                &[("if-none-match", supplied), ("if-modified-since", &date)],
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }
}

#[tokio::test]
async fn date_validators_return_304_only_for_parseable_current_or_newer_dates() {
    let (_temp, app) = fixture(b"safe");
    let first = app.clone().oneshot(request("HEAD", &[])).await.unwrap();
    let date = first.headers()["last-modified"].to_str().unwrap();
    for method in ["GET", "HEAD"] {
        let response = app
            .clone()
            .oneshot(request(method, &[("if-modified-since", date)]))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        assert!(response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .is_empty());
    }
    for date in ["Thu, 01 Jan 1970 00:00:00 GMT", "not a date"] {
        assert_eq!(
            app.clone()
                .oneshot(request("GET", &[("if-modified-since", date)]))
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }
}

#[tokio::test]
async fn if_range_weak_etag_or_changed_or_invalid_date_falls_back_to_full_representation() {
    let (_temp, app) = fixture(b"0123456789");
    let first = app.clone().oneshot(request("HEAD", &[])).await.unwrap();
    let etag = first.headers()["etag"].to_str().unwrap();
    for value in [
        etag,
        etag.strip_prefix("W/").unwrap(),
        "Thu, 01 Jan 1970 00:00:00 GMT",
        "broken",
    ] {
        let response = app
            .clone()
            .oneshot(request(
                "GET",
                &[("range", "bytes=2-5"), ("if-range", value)],
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.into_body().collect().await.unwrap().to_bytes(),
            "0123456789"
        );
    }
}

#[tokio::test]
async fn atomic_replacement_invalidates_etag_and_range_stream_keeps_original_inode() {
    let (temp, app) = fixture(b"0123456789");
    let response = app
        .clone()
        .oneshot(request("GET", &[("range", "bytes=2-5")]))
        .await
        .unwrap();
    let old_etag = response.headers()["etag"].to_str().unwrap().to_owned();
    let project = temp.path().join(ID);
    fs::write(project.join("replacement"), b"new new new").unwrap();
    fs::rename(project.join("replacement"), project.join("index.html")).unwrap();
    assert_eq!(
        response.into_body().collect().await.unwrap().to_bytes(),
        "2345"
    );
    let changed = app
        .oneshot(request("GET", &[("if-none-match", &old_etag)]))
        .await
        .unwrap();
    assert_eq!(changed.status(), StatusCode::OK);
    assert_ne!(changed.headers()["etag"], old_etag);
    assert_eq!(
        changed.into_body().collect().await.unwrap().to_bytes(),
        "new new new"
    );
}

#[tokio::test]
async fn growth_after_open_cannot_expand_range_or_full_body() {
    for range in [None, Some("bytes=7-")] {
        let (temp, app) = fixture(b"0123456789");
        let headers = range
            .map(|value| vec![("range", value)])
            .unwrap_or_default();
        let response = app.oneshot(request("GET", &headers)).await.unwrap();
        OpenOptions::new()
            .append(true)
            .open(temp.path().join(ID).join("index.html"))
            .unwrap()
            .write_all(b"DO NOT INCLUDE")
            .unwrap();
        let expected = if range.is_some() { "789" } else { "0123456789" };
        assert_eq!(
            response.into_body().collect().await.unwrap().to_bytes(),
            expected
        );
    }
}

#[tokio::test]
async fn conditional_requests_release_worker_slots_without_streaming_and_ranges_hold_them() {
    let temp = tempdir().unwrap();
    fs::create_dir(temp.path().join(ID)).unwrap();
    fs::write(temp.path().join(ID).join("index.html"), b"0123456789").unwrap();
    let app = router(
        StaticRoot::with_limits(
            File::open(temp.path()).unwrap(),
            false,
            ReaderLimits {
                workers: 1,
                queued: 0,
                ..ReaderLimits::default()
            },
        )
        .unwrap(),
    );
    for _ in 0..10 {
        let response = app
            .clone()
            .oneshot(request("GET", &[("if-none-match", "*")]))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        // Holding a 304 response must not hold an open-file streaming permit.
        let _held = response;
    }
    let ranged = app
        .clone()
        .oneshot(request("GET", &[("range", "bytes=2-5")]))
        .await
        .unwrap();
    assert_eq!(ranged.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        app.clone()
            .oneshot(request("GET", &[]))
            .await
            .unwrap()
            .status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    drop(ranged);
    assert_eq!(
        app.oneshot(request("GET", &[])).await.unwrap().status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn duplicate_range_is_ignored_and_conditionals_never_bypass_safe_file_open() {
    let (_temp, app) = fixture(b"safe");
    let response = app
        .clone()
        .oneshot(request(
            "GET",
            &[("range", "bytes=0-1"), ("range", "bytes=2-3")],
        ))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    for path in ["missing", "%2e%2e/secret", ".env"] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/public/{ID}/{path}"))
                    .header("if-none-match", "*")
                    .header("range", "bytes=0-1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert!(!response.headers().contains_key("etag"));
    }
}
