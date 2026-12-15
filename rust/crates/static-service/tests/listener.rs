use std::{
    fs::{self, File},
    io,
    path::Path,
    time::Duration,
};
use tempfile::tempdir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    sync::oneshot,
    task::JoinHandle,
    time::{sleep, timeout},
};
use zawertun_static_service::{
    listener::{serve_bounded, serve_bounded_with_keepalive},
    router, StaticRoot,
};

const ID: &str = "123e4567-e89b-42d3-a456-426614174000";

#[tokio::test]
async fn opt_in_keepalive_reuses_socket_but_hard_lifetime_still_closes_it() {
    let fixture = tempdir().unwrap();
    let path = fixture.path().join("keepalive.sock");
    let listener = UnixListener::bind(&path).unwrap();
    let app = router(StaticRoot::from_directory(File::open(fixture.path()).unwrap()).unwrap());
    let (stop, signal) = oneshot::channel();
    let task = tokio::spawn(serve_bounded_with_keepalive(
        listener,
        app,
        1,
        Duration::from_millis(600),
        true,
        async {
            let _ = signal.await;
        },
    ));
    let mut stream = UnixStream::connect(&path).await.unwrap();
    for _ in 0..2 {
        stream
            .write_all(b"GET /_health HTTP/1.1\r\nHost: local\r\n\r\n")
            .await
            .unwrap();
        let mut headers = Vec::new();
        while !headers.ends_with(b"\r\n\r\n") {
            let mut byte = [0u8; 1];
            timeout(Duration::from_secs(2), stream.read_exact(&mut byte))
                .await
                .unwrap()
                .unwrap();
            headers.push(byte[0]);
            assert!(headers.len() < 4096);
        }
        let text = String::from_utf8(headers).unwrap();
        assert!(text.starts_with("HTTP/1.1 200"));
        let length = text
            .lines()
            .find_map(|line| {
                line.to_ascii_lowercase()
                    .strip_prefix("content-length: ")
                    .and_then(|n| n.trim().parse::<usize>().ok())
            })
            .unwrap();
        let mut body = vec![0; length];
        stream.read_exact(&mut body).await.unwrap();
        assert_eq!(body, b"{\"status\":\"ok\"}");
    }
    let mut byte = [0u8; 1];
    assert_eq!(
        timeout(Duration::from_secs(2), stream.read(&mut byte))
            .await
            .unwrap()
            .unwrap(),
        0
    );
    stop.send(()).unwrap();
    task.await.unwrap().unwrap();
}
fn server(
    socket: &Path,
    projects: &Path,
    max: usize,
    lifetime: Duration,
) -> (oneshot::Sender<()>, JoinHandle<io::Result<()>>) {
    let listener = UnixListener::bind(socket).unwrap();
    let app = router(StaticRoot::from_directory(File::open(projects).unwrap()).unwrap());
    let (stop, signal) = oneshot::channel();
    let task = tokio::spawn(serve_bounded(listener, app, max, lifetime, async {
        let _ = signal.await;
    }));
    (stop, task)
}
async fn response(path: &Path, uri: &str) -> Vec<u8> {
    let mut socket = UnixStream::connect(path).await.unwrap();
    socket
        .write_all(
            format!("GET {uri} HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n").as_bytes(),
        )
        .await
        .unwrap();
    let mut output = Vec::new();
    timeout(Duration::from_secs(3), socket.read_to_end(&mut output))
        .await
        .unwrap()
        .unwrap();
    output
}

#[tokio::test]
async fn incomplete_headers_expire_and_excess_connections_are_closed() {
    let fixture = tempdir().unwrap();
    let sock = fixture.path().join("listener.sock");
    let (stop, task) = server(&sock, fixture.path(), 1, Duration::from_millis(700));
    let mut slow = UnixStream::connect(&sock).await.unwrap();
    slow.write_all(b"GET /_health HTTP/1.1\r\nHost: local\r\nX-Slow: ")
        .await
        .unwrap();
    sleep(Duration::from_millis(100)).await;
    let mut rejected = UnixStream::connect(&sock).await.unwrap();
    let _ = rejected
        .write_all(b"GET /_health HTTP/1.1\r\nHost: local\r\n\r\n")
        .await;
    let mut data = [0u8; 256];
    let result = timeout(Duration::from_millis(500), rejected.read(&mut data))
        .await
        .unwrap();
    assert!(
        matches!(result, Ok(0) | Err(_)),
        "saturated client should be closed"
    );
    assert_eq!(
        timeout(Duration::from_secs(2), slow.read(&mut data))
            .await
            .unwrap()
            .unwrap(),
        0,
        "slow incomplete headers must be closed"
    );
    let result = response(&sock, "/_health").await;
    assert!(result.starts_with(b"HTTP/1.1 200"));
    stop.send(()).unwrap();
    task.await.unwrap().unwrap();
}

#[tokio::test]
async fn stalled_downloads_expire_and_release_connection_and_file_slots() {
    let fixture = tempdir().unwrap();
    let sock = fixture.path().join("listener.sock");
    let project = fixture.path().join(ID);
    fs::create_dir(&project).unwrap();
    let large = File::create(project.join("large.bin")).unwrap();
    large.set_len(20 * 1024 * 1024).unwrap();
    fs::write(project.join("index.html"), b"safe").unwrap();
    let (stop, task) = server(&sock, fixture.path(), 4, Duration::from_secs(2));
    let mut streams = Vec::new();
    for _ in 0..4 {
        let mut stream = UnixStream::connect(&sock).await.unwrap();
        stream
            .write_all(
                format!("GET /public/{ID}/large.bin HTTP/1.1\r\nHost: local\r\n\r\n").as_bytes(),
            )
            .await
            .unwrap();
        let mut header = [0u8; 256];
        let count = timeout(Duration::from_secs(1), stream.read(&mut header))
            .await
            .unwrap()
            .unwrap();
        assert!(header[..count].starts_with(b"HTTP/1.1 200"));
        streams.push(stream);
    }
    // Let each receiver's kernel buffer fill. These clients then make no progress.
    sleep(Duration::from_millis(2300)).await;
    let small = response(&sock, &format!("/public/{ID}/index.html")).await;
    assert!(
        small.starts_with(b"HTTP/1.1 200"),
        "new requests must recover after deadline"
    );
    assert!(small.ends_with(b"safe"));
    for mut stream in streams {
        let mut buffered = Vec::new();
        let _ = timeout(Duration::from_secs(2), stream.read_to_end(&mut buffered))
            .await
            .expect("stalled socket should close");
        assert!(
            buffered.len() < 20 * 1024 * 1024,
            "stalled response should be cut off"
        );
    }
    stop.send(()).unwrap();
    task.await.unwrap().unwrap();
}

#[tokio::test]
async fn shutdown_closes_incomplete_connections_without_waiting_for_deadline() {
    let fixture = tempdir().unwrap();
    let sock = fixture.path().join("listener.sock");
    let (stop, task) = server(&sock, fixture.path(), 1, Duration::from_secs(30));
    let mut stream = UnixStream::connect(&sock).await.unwrap();
    stream.write_all(b"GET / HTTP/1.1\r\n").await.unwrap();
    sleep(Duration::from_millis(30)).await;
    stop.send(()).unwrap();
    timeout(Duration::from_secs(1), task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let mut byte = [0u8; 1];
    assert_eq!(
        timeout(Duration::from_secs(1), stream.read(&mut byte))
            .await
            .unwrap()
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn invalid_limits_fail_without_starting_accept_loop() {
    let fixture = tempdir().unwrap();
    let listener = UnixListener::bind(fixture.path().join("bad.sock")).unwrap();
    let app = router(StaticRoot::from_directory(File::open(fixture.path()).unwrap()).unwrap());
    let error = serve_bounded(
        listener,
        app,
        0,
        Duration::from_secs(1),
        std::future::pending(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
}

#[tokio::test]
async fn deadline_cancels_handler_even_when_it_is_not_polling_the_socket() {
    let fixture = tempdir().unwrap();
    let path = fixture.path().join("hung-handler.sock");
    let listener = UnixListener::bind(&path).unwrap();
    let app = axum::Router::new()
        .route(
            "/hang",
            axum::routing::get(|| async { std::future::pending::<&'static str>().await }),
        )
        .route("/ready", axum::routing::get(|| async { "ready" }));
    let (stop, signal) = oneshot::channel();
    let task = tokio::spawn(serve_bounded(
        listener,
        app,
        1,
        Duration::from_millis(500),
        async {
            let _ = signal.await;
        },
    ));
    let mut slow = UnixStream::connect(&path).await.unwrap();
    slow.write_all(b"GET /hang HTTP/1.1\r\nHost: local\r\n\r\n")
        .await
        .unwrap();
    let mut byte = [0u8; 1];
    assert_eq!(
        timeout(Duration::from_secs(2), slow.read(&mut byte))
            .await
            .unwrap()
            .unwrap(),
        0
    );
    let ready = response(&path, "/ready").await;
    assert!(ready.starts_with(b"HTTP/1.1 200"));
    assert!(ready.ends_with(b"ready"));
    stop.send(()).unwrap();
    task.await.unwrap().unwrap();
}

#[tokio::test]
async fn late_response_retires_keepalive_before_hard_cutoff() {
    let fixture = tempdir().unwrap();
    let path = fixture.path().join("retire.sock");
    let listener = UnixListener::bind(&path).unwrap();
    let app = axum::Router::new().route(
        "/",
        axum::routing::get(|| async {
            sleep(Duration::from_millis(4100)).await;
            "complete"
        }),
    );
    let (stop, signal) = oneshot::channel::<()>();
    let task = tokio::spawn(serve_bounded_with_keepalive(
        listener,
        app,
        1,
        Duration::from_secs(5),
        true,
        async {
            let _ = signal.await;
        },
    ));
    let mut stream = UnixStream::connect(&path).await.unwrap();
    stream
        .write_all(b"GET / HTTP/1.1\r\nHost: local\r\n\r\n")
        .await
        .unwrap();
    let mut bytes = Vec::new();
    timeout(Duration::from_secs(6), stream.read_to_end(&mut bytes))
        .await
        .unwrap()
        .unwrap();
    let reply = String::from_utf8(bytes).unwrap();
    assert!(reply.starts_with("HTTP/1.1 200"));
    assert!(reply
        .lines()
        .any(|line| line.eq_ignore_ascii_case("connection: close")));
    assert!(reply.ends_with("\r\n\r\ncomplete"));
    stop.send(()).unwrap();
    task.await.unwrap().unwrap();
}
