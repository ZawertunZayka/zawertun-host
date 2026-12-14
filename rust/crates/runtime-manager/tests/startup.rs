//! Composition regression through a fake Docker Unix socket, not kernel isolation.
#![recursion_limit = "512"]
#[path = "common/fleet_fixture.rs"]
mod fixture;
#[path = "common/php_fixture.rs"]
mod php;
#[path = "common/companion_fixture.rs"]
mod sftp;
use axum::{
    body::Body,
    extract::{OriginalUri, State},
    http::Method,
    response::Response,
    Router,
};
use bollard::{Docker, API_DEFAULT_VERSION};
use fixture::{policies, Source};
use serde_json::{json, Value};
use std::{
    fs::File,
    os::unix::fs::PermissionsExt,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::net::UnixListener;
use uuid::Uuid;
use zawertun_resource_policy::{
    cgroups::CgroupSnapshot,
    reservations::{Ledger, Observation},
    MetricError, Policy, Pressure, Snapshot,
};
use zawertun_runtime_inspector::{
    budget::Metrics,
    control::ControlError,
    discovery::{discover, DiscoveryConfig},
    fleet_profile::verify_fleet,
    intent::StartGuard,
    recovery::{RecoveryError, RecoverySource},
    startup::{PreparedRuntime, StartupConfig},
    writer_lock::WriterLock,
};
use zawertun_runtime_store::{Desired, Error as StoreError, Intent, Version};
use zawertun_scheduler::Scheduler;
const CID: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
const MIB: u64 = 1024 * 1024;
struct MetricsSource;
impl Metrics for MetricsSource {
    fn read(&self) -> Result<Observation, MetricError> {
        let pressure = Pressure {
            some_avg10: 0.0,
            full_avg10: Some(0.0),
        };
        let psi = "some avg10=0 avg60=0 avg300=0 total=0\nfull avg10=0 avg60=0 avg300=0 total=0\n";
        Ok(Observation {
            host: Snapshot::parse(
                "MemTotal: 1048576 kB\nMemAvailable: 524288 kB\n",
                "0 0 0 1/100 1\n",
                psi,
                psi,
                psi,
            )
            .unwrap(),
            cgroup: CgroupSnapshot {
                cpu_millis: 250,
                memory_limit: Some(1024 * MIB),
                memory_headroom: Some(512 * MIB),
                cpu_pressure: pressure,
                io_pressure: pressure,
                memory_pressure: pressure,
            },
        })
    }
}
fn ledger() -> Ledger {
    Ledger::new(
        Policy {
            memory_reserve_bytes: 64 * MIB,
            max_load_per_cpu: 1.0,
            max_cpu_some_avg10: 10.0,
            max_io_some_avg10: 10.0,
            max_io_full_avg10: 10.0,
            max_memory_some_avg10: 10.0,
            max_memory_full_avg10: 10.0,
        },
        1,
        100,
    )
    .unwrap()
}
struct Guard;
impl StartGuard for Guard {
    async fn authorize_start(&self, _: Uuid, _: Uuid) -> Result<(), ControlError> {
        Ok(())
    }
}
struct Intents {
    desired: Desired,
    owner: Uuid,
}
impl RecoverySource for Intents {
    async fn verify(&self, expected: &[Intent]) -> Result<(), StoreError> {
        if self.page(Uuid::nil(), 1).await? != expected {
            return Err(StoreError::StaleVersion);
        }
        Ok(())
    }

    async fn page(&self, after: Uuid, _: i64) -> Result<Vec<Intent>, StoreError> {
        Ok(if after.is_nil() {
            vec![Intent {
                project: php::project(),
                owner: self.owner,
                desired: self.desired,
                eligible: true,
                version: Version {
                    epoch: Uuid::from_u128(99),
                    revision: 0,
                },
            }]
        } else {
            vec![]
        })
    }
}
struct FakeDocker {
    inspected: Mutex<Value>,
    calls: Mutex<Vec<(Method, String)>>,
}
async fn docker(
    State(fake): State<Arc<FakeDocker>>,
    method: Method,
    OriginalUri(uri): OriginalUri,
) -> Response<Body> {
    fake.calls
        .lock()
        .unwrap()
        .push((method.clone(), uri.path().into()));
    assert!(
        uri.path().contains(CID),
        "only the immutable PHP container may be addressed"
    );
    let mut inspected = fake.inspected.lock().unwrap();
    if method == Method::GET && uri.path().ends_with("/top") {
        return Response::builder().header("content-type","application/json")
          .body(Body::from(json!({"Titles":["PID","PPID","COMMAND"],"Processes":[["10","9","nginx"],["11","10","nginx"],["13","10","php-fpm"]]}).to_string())).unwrap();
    }
    if method == Method::GET && uri.path().ends_with("/json") {
        return Response::builder()
            .header("content-type", "application/json")
            .body(Body::from(inspected.to_string()))
            .unwrap();
    }
    if method == Method::POST && (uri.path().ends_with("/start") || uri.path().ends_with("/stop")) {
        let running = uri.path().ends_with("/start");
        inspected["State"]["Running"] = json!(running);
        inspected["State"]["Status"] = json!(if running { "running" } else { "exited" });
        return Response::builder().status(204).body(Body::empty()).unwrap();
    }
    Response::builder().status(404).body(Body::empty()).unwrap()
}
struct Lab {
    _directory: tempfile::TempDir,
    server: tokio::task::JoinHandle<()>,
    fake: Arc<FakeDocker>,
    prepared: Option<PreparedRuntime<MetricsSource>>,
}
impl Drop for Lab {
    fn drop(&mut self) {
        self.server.abort();
    }
}
async fn lab(native: bool, running: bool) -> Lab {
    let mut source = Source::new(native);
    let state = &mut source.containers.get_mut(CID).unwrap()["State"];
    state["Pid"] = json!(10);
    state["Running"] = json!(running);
    state["Status"] = json!(if running { "running" } else { "exited" });
    state["ExitCode"] = json!(0);
    if !running {
        source.networks.get_mut(php::NETWORK).unwrap()["Containers"] = json!({});
    }
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let fleet = verify_fleet(&raw, policies(native)).unwrap();
    let directory = tempfile::tempdir().unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let writer = WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap();
    let socket = directory.path().join("docker.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    let fake = Arc::new(FakeDocker {
        inspected: Mutex::new(source.containers[CID].clone()),
        calls: Mutex::new(vec![]),
    });
    let app = Router::new().fallback(docker).with_state(fake.clone());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let docker =
        Docker::connect_with_unix(socket.to_str().unwrap(), 5, API_DEFAULT_VERSION).unwrap();
    let prepared = PreparedRuntime::new(
        fleet,
        docker,
        MetricsSource,
        ledger(),
        writer,
        StartupConfig::default(),
    )
    .unwrap();
    assert!(
        fake.calls.lock().unwrap().is_empty(),
        "preparation must be read-only and local"
    );
    Lab {
        _directory: directory,
        server,
        fake,
        prepared: Some(prepared),
    }
}
fn scheduler() -> Scheduler {
    Scheduler::new(1, 8, Duration::from_secs(2)).unwrap()
}
fn mutations(fake: &FakeDocker) -> usize {
    fake.calls
        .lock()
        .unwrap()
        .iter()
        .filter(|(method, _)| *method == Method::POST)
        .count()
}

#[tokio::test]
async fn active_companion_is_charged_before_php_admission() {
    let mut lab = lab(true, false).await;
    let prepared = lab.prepared.take().unwrap();
    let summary = prepared.summary();
    assert_eq!(
        (
            summary.projects,
            summary.running_projects,
            summary.companions,
            summary.running_companions
        ),
        (1, 0, 1, 1)
    );
    let pending = prepared
        .recover(
            scheduler(),
            Guard,
            Intents {
                desired: Desired::Enabled,
                owner: php::owner(),
            },
        )
        .await
        .unwrap();
    assert_eq!(mutations(&lab.fake), 0);
    let controller = pending.activate_after_quiescence();
    assert_eq!(
        controller
            .start(php::owner(), php::project(), Duration::from_secs(2))
            .await,
        Err(ControlError::ResourceDenied)
    );
    assert_eq!(
        mutations(&lab.fake),
        0,
        "companion CPU leaves no room for PHP; must not call Docker start"
    );
}
#[tokio::test]
async fn same_php_fits_without_companion_and_stop_releases_its_reservation() {
    let mut lab = lab(false, false).await;
    let pending = lab
        .prepared
        .take()
        .unwrap()
        .recover(
            scheduler(),
            Guard,
            Intents {
                desired: Desired::Enabled,
                owner: php::owner(),
            },
        )
        .await
        .unwrap();
    let controller = pending.activate_after_quiescence();
    controller
        .start(php::owner(), php::project(), Duration::from_secs(2))
        .await
        .unwrap();
    controller.stop(php::owner(), php::project()).await.unwrap();
    assert_eq!(
        controller
            .start(php::owner(), php::project(), Duration::from_secs(2))
            .await,
        Err(ControlError::Disabled)
    );
    controller
        .enable(php::owner(), php::project())
        .await
        .unwrap();
    controller
        .start(php::owner(), php::project(), Duration::from_secs(2))
        .await
        .unwrap();
    assert_eq!(mutations(&lab.fake), 3);
}
#[tokio::test]
async fn wrong_persistent_owner_fails_before_docker_and_releases_writer() {
    let mut lab = lab(false, true).await;
    let result = lab
        .prepared
        .take()
        .unwrap()
        .recover(
            scheduler(),
            Guard,
            Intents {
                desired: Desired::Enabled,
                owner: Uuid::from_u128(999),
            },
        )
        .await;
    assert!(matches!(result, Err(RecoveryError::IdentityMismatch)));
    assert!(lab.fake.calls.lock().unwrap().is_empty());
    WriterLock::acquire(&File::open(lab._directory.path()).unwrap())
        .expect("failed startup must not retain writer lease");
}
#[tokio::test]
async fn running_manual_stop_survives_startup_without_automatic_wake_or_stop() {
    let mut lab = lab(false, true).await;
    let pending = lab
        .prepared
        .take()
        .unwrap()
        .recover(
            scheduler(),
            Guard,
            Intents {
                desired: Desired::ManualStopped,
                owner: php::owner(),
            },
        )
        .await
        .unwrap();
    assert_eq!(pending.summary().manual_stop_pending, 1);
    assert_eq!(mutations(&lab.fake), 0);
    let controller = pending.activate_after_quiescence();
    assert_eq!(
        controller
            .start(php::owner(), php::project(), Duration::from_secs(2))
            .await,
        Err(ControlError::Disabled)
    );
    controller.stop(php::owner(), php::project()).await.unwrap();
    assert_eq!(mutations(&lab.fake), 1);
}

#[tokio::test]
async fn surviving_exec_vetoes_stop_without_losing_the_budget_or_blocking_retry() {
    let mut lab = lab(false, true).await;
    let pending = lab
        .prepared
        .take()
        .unwrap()
        .recover(
            scheduler(),
            Guard,
            Intents {
                desired: Desired::ManualStopped,
                owner: php::owner(),
            },
        )
        .await
        .unwrap();
    let controller = pending.activate_after_quiescence();
    lab.fake.inspected.lock().unwrap()["ExecIDs"] = json!(["d".repeat(64)]);
    for _ in 0..2 {
        assert_eq!(
            controller.stop(php::owner(), php::project()).await,
            Err(ControlError::ActiveLeases)
        );
        assert_eq!(mutations(&lab.fake), 0);
    }
    lab.fake.inspected.lock().unwrap()["ExecIDs"] = json!([]);
    controller.stop(php::owner(), php::project()).await.unwrap();
    assert_eq!(mutations(&lab.fake), 1);
}
