use axum::{
    body::Body,
    extract::{OriginalUri, State},
    http::{header, Method},
    response::Response,
    Router,
};
use bollard::{Docker, API_DEFAULT_VERSION};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tempfile::tempdir;
use tokio::net::UnixListener;
use uuid::Uuid;
use zawertun_runtime_inspector::{
    control::{BollardOperations, ContainerOperations, ControlError, PinnedInventoryError},
    inventory::{verify_resource_profile, ResourceCeilings, VerifiedResourceProfile},
};

fn project() -> Uuid {
    Uuid::from_u128(1)
}
fn owner() -> Uuid {
    Uuid::from_u128(2)
}
fn container_id() -> String {
    "abcdef0123456789".repeat(4)
}
fn inspected() -> Value {
    json!({
        "Id":container_id(),"Name":format!("/zh-p-{}",project()),
        "Config":{"Labels":{"zawertun.project":project().to_string(),"zawertun.owner":owner().to_string()}},
        "HostConfig":{"Memory":134217728,"MemorySwap":134217728,"NanoCpus":250000000,"PidsLimit":64},
        "State":{"Pid":10,"Running":true,"Status":"running","ExitCode":0,"Paused":false,"Restarting":false,"Dead":false}
    })
}
fn profile() -> VerifiedResourceProfile {
    verify_resource_profile(
        &serde_json::from_value(inspected()).unwrap(),
        project(),
        owner(),
        ResourceCeilings {
            memory_bytes: 134217728,
            nano_cpus: 250000000,
            pids: 64,
        },
    )
    .unwrap()
}

struct Fake {
    calls: Mutex<Vec<(Method, String)>>,
    response: Mutex<Value>,
}
async fn docker(
    State(fake): State<Arc<Fake>>,
    method: Method,
    OriginalUri(uri): OriginalUri,
) -> Response<Body> {
    fake.calls
        .lock()
        .unwrap()
        .push((method.clone(), uri.path().to_owned()));
    if method == Method::GET && uri.path().ends_with("/top") {
        return Response::builder().header("content-type","application/json")
          .body(Body::from(json!({"Titles":["PID","PPID","COMMAND"],"Processes":[["10","9","nginx"],["11","10","nginx"],["13","10","php-fpm"]]}).to_string())).unwrap();
    }
    if method == Method::GET && uri.path().ends_with("/json") {
        return Response::builder()
            .status(200)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(fake.response.lock().unwrap().to_string()))
            .unwrap();
    }
    if method == Method::POST && (uri.path().ends_with("/start") || uri.path().ends_with("/stop")) {
        return Response::builder().status(204).body(Body::empty()).unwrap();
    }
    Response::builder().status(404).body(Body::empty()).unwrap()
}
async fn fixture() -> (
    tempfile::TempDir,
    tokio::task::JoinHandle<()>,
    Arc<Fake>,
    BollardOperations,
) {
    let tmp = tempdir().unwrap();
    let socket = tmp.path().join("fake-docker.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let fake = Arc::new(Fake {
        calls: Mutex::new(Vec::new()),
        response: Mutex::new(inspected()),
    });
    let app = Router::new().fallback(docker).with_state(fake.clone());
    let handle = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client =
        Docker::connect_with_unix(socket.to_str().unwrap(), 5, API_DEFAULT_VERSION).unwrap();
    let operations = BollardOperations::from_verified_inventory(client, vec![profile()]).unwrap();
    (tmp, handle, fake, operations)
}

#[tokio::test]
async fn inspect_start_and_stop_address_only_pinned_full_id() {
    let (_tmp, server, fake, operations) = fixture().await;
    assert!(
        operations
            .inspect(project(), owner())
            .await
            .unwrap()
            .running
    );
    operations.start(project()).await.unwrap();
    operations.stop(project()).await.unwrap();
    let calls = fake.calls.lock().unwrap();
    assert_eq!(calls.len(), 5);
    for ((method, path), (expected_method, action)) in calls.iter().zip([
        (Method::GET, "json"),
        (Method::POST, "start"),
        (Method::GET, "json"),
        (Method::GET, "top"),
        (Method::POST, "stop"),
    ]) {
        assert_eq!(*method, expected_method);
        assert!(path.ends_with(&format!("/containers/{}/{action}", container_id())));
        assert!(!path.contains("zh-p-"));
    }
    server.abort();
}

#[tokio::test]
async fn unknown_project_and_foreign_owner_make_no_docker_requests() {
    let (_tmp, server, fake, operations) = fixture().await;
    let other = Uuid::from_u128(3);
    assert_eq!(
        operations.inspect(project(), other).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(
        operations.inspect(other, owner()).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(operations.start(other).await, Err(ControlError::NotFound));
    assert_eq!(operations.stop(other).await, Err(ControlError::NotFound));
    assert!(fake.calls.lock().unwrap().is_empty());
    server.abort();
}

#[tokio::test]
async fn inspect_rejects_replaced_id_name_owner_and_ambiguous_state() {
    let (_tmp, server, fake, operations) = fixture().await;
    for (path, replacement, expected) in [
        ("/Id", json!("b".repeat(64)), ControlError::NotFound),
        ("/Name", json!("/renamed"), ControlError::NotFound),
        (
            "/Config/Labels/zawertun.project",
            json!(owner()),
            ControlError::NotFound,
        ),
        (
            "/Config/Labels/zawertun.owner",
            json!(project()),
            ControlError::NotFound,
        ),
        (
            "/State/Status",
            json!("restarting"),
            ControlError::DockerUnavailable,
        ),
        (
            "/State/Status",
            json!("paused"),
            ControlError::DockerUnavailable,
        ),
        (
            "/State/Running",
            json!(false),
            ControlError::DockerUnavailable,
        ),
        (
            "/State/Paused",
            json!(true),
            ControlError::DockerUnavailable,
        ),
        (
            "/State/Restarting",
            Value::Null,
            ControlError::DockerUnavailable,
        ),
        ("/State/Dead", json!(true), ControlError::DockerUnavailable),
    ] {
        let mut response = inspected();
        *response.pointer_mut(path).unwrap() = replacement;
        *fake.response.lock().unwrap() = response;
        assert_eq!(
            operations.inspect(project(), owner()).await,
            Err(expected),
            "{path}"
        );
    }
    assert!(fake
        .calls
        .lock()
        .unwrap()
        .iter()
        .all(|(method, _)| *method == Method::GET));
    server.abort();
}

#[test]
fn constructor_rejects_invalid_and_duplicate_pins() {
    let tmp = tempdir().unwrap();
    let socket = tmp.path().join("unused.sock");
    let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
    let client =
        || Docker::connect_with_unix(socket.to_str().unwrap(), 5, API_DEFAULT_VERSION).unwrap();
    for field in ["project", "owner", "short-id", "uppercase-id", "invalid-id"] {
        let mut item = profile();
        match field {
            "project" => item.project.project = Uuid::nil(),
            "owner" => item.project.owner = Uuid::nil(),
            "short-id" => item.container_id.truncate(12),
            "uppercase-id" => item.container_id = "A".repeat(64),
            _ => item.container_id = "g".repeat(64),
        }
        assert!(
            matches!(
                BollardOperations::from_verified_inventory(client(), vec![item]),
                Err(PinnedInventoryError::Invalid)
            ),
            "{field}"
        );
    }
    let mut same_project = profile();
    same_project.container_id = "b".repeat(64);
    assert!(matches!(
        BollardOperations::from_verified_inventory(client(), vec![profile(), same_project]),
        Err(PinnedInventoryError::DuplicateProject)
    ));
    let mut same_container = profile();
    same_container.project.project = Uuid::from_u128(3);
    assert!(matches!(
        BollardOperations::from_verified_inventory(client(), vec![profile(), same_container]),
        Err(PinnedInventoryError::DuplicateContainer)
    ));
    assert!(matches!(
        BollardOperations::from_verified_inventory(
            client(),
            (0..10001).map(|_| profile()).collect()
        ),
        Err(PinnedInventoryError::Invalid)
    ));
}
