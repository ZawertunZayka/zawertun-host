use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
};
use tokio::sync::{Notify, Semaphore};
use uuid::Uuid;
use zawertun_resource_policy::{
    cgroups::CgroupSnapshot,
    reservations::{Kind, Ledger, Observation, Request, ResourceId},
    MetricError, Policy, Pressure, Snapshot,
};
use zawertun_runtime_inspector::{
    budget::{BudgetedOperations, InventoryError, Metrics, VerifiedProject},
    control::{ContainerOperations, ControlError},
    ProjectState,
};
const MIB: u64 = 1024 * 1024;
fn id(n: u128) -> Uuid {
    Uuid::from_u128(n)
}
fn request(n: u128) -> Request {
    Request {
        resource: ResourceId {
            project: *id(n).as_bytes(),
            kind: Kind::Project,
        },
        memory_bytes: 256 * MIB,
        cpu_millis: 100,
    }
}
fn observation() -> Observation {
    const P:&str="some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n";
    let p = Pressure {
        some_avg10: 0.0,
        full_avg10: Some(0.0),
    };
    Observation {
        host: Snapshot::parse(
            "MemTotal: 1048576 kB\nMemAvailable: 524288 kB\n",
            "0.1 0.1 0.1 1/100 1\n",
            P,
            P,
            P,
        )
        .unwrap(),
        cgroup: CgroupSnapshot {
            cpu_millis: 2000,
            memory_limit: Some(1024 * MIB),
            memory_headroom: Some(512 * MIB),
            cpu_pressure: p,
            io_pressure: p,
            memory_pressure: p,
        },
    }
}
fn ledger() -> Ledger {
    Ledger::new(
        Policy {
            memory_reserve_bytes: 256 * MIB,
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
#[derive(Clone)]
struct Source(Arc<AtomicBool>);
impl Metrics for Source {
    fn read(&self) -> Result<Observation, MetricError> {
        if self.0.load(Ordering::SeqCst) {
            Err(MetricError::Read("fixture"))
        } else {
            Ok(observation())
        }
    }
}
struct Fake {
    running: Mutex<HashMap<Uuid, bool>>,
    starts: AtomicUsize,
    stops: AtomicUsize,
    fail_start: AtomicBool,
    fail_stop: AtomicBool,
    fail_inspect: AtomicBool,
    post_start_inspect_error: Mutex<Option<ControlError>>,
    block_start: AtomicBool,
    entered: Notify,
    release: Semaphore,
}
impl Fake {
    fn new() -> Self {
        Self {
            running: Mutex::new(HashMap::new()),
            starts: AtomicUsize::new(0),
            stops: AtomicUsize::new(0),
            fail_start: AtomicBool::new(false),
            fail_stop: AtomicBool::new(false),
            fail_inspect: AtomicBool::new(false),
            post_start_inspect_error: Mutex::new(None),
            block_start: AtomicBool::new(false),
            entered: Notify::new(),
            release: Semaphore::new(0),
        }
    }
}
#[derive(Clone)]
struct Operations(Arc<Fake>);
impl ContainerOperations for Operations {
    async fn inspect(&self, p: Uuid, o: Uuid) -> Result<ProjectState, ControlError> {
        if o != id(99) {
            return Err(ControlError::NotFound);
        }
        if self.0.starts.load(Ordering::SeqCst) > 0 {
            if let Some(error) = *self.0.post_start_inspect_error.lock().unwrap() {
                return Err(error);
            }
        }
        if self.0.fail_inspect.load(Ordering::SeqCst) {
            return Err(ControlError::DockerUnavailable);
        }
        let running = *self.0.running.lock().unwrap().get(&p).unwrap_or(&false);
        Ok(ProjectState {
            running,
            status: if running { "running" } else { "exited" }.into(),
            exit_code: 0,
        })
    }
    async fn start(&self, p: Uuid) -> Result<(), ControlError> {
        self.0.starts.fetch_add(1, Ordering::SeqCst);
        self.0.entered.notify_one();
        if self.0.block_start.load(Ordering::SeqCst) {
            self.0.release.acquire().await.unwrap().forget();
        }
        self.0.running.lock().unwrap().insert(p, true);
        if self.0.fail_start.load(Ordering::SeqCst) {
            Err(ControlError::DockerUnavailable)
        } else {
            Ok(())
        }
    }
    async fn stop(&self, p: Uuid) -> Result<(), ControlError> {
        self.0.stops.fetch_add(1, Ordering::SeqCst);
        self.0.running.lock().unwrap().insert(p, false);
        if self.0.fail_stop.load(Ordering::SeqCst) {
            Err(ControlError::DockerUnavailable)
        } else {
            Ok(())
        }
    }
}
type Adapter = BudgetedOperations<Operations, Source>;
fn setup(running: bool) -> (Adapter, Arc<Fake>, Arc<AtomicBool>) {
    let fake = Arc::new(Fake::new());
    fake.running.lock().unwrap().insert(id(1), running);
    let missing = Arc::new(AtomicBool::new(false));
    let inventory = (1..=2)
        .map(|p| VerifiedProject {
            project: id(p),
            owner: id(99),
            request: request(p),
            running: running && p == 1,
        })
        .collect();
    let adapter = Adapter::from_verified_inventory(
        Operations(fake.clone()),
        Source(missing.clone()),
        ledger(),
        inventory,
        vec![],
        2,
    )
    .unwrap();
    (adapter, fake, missing)
}
#[tokio::test]
async fn pending_reservations_prevent_overbooking_and_verified_stop_releases_capacity() {
    let (adapter, fake, _) = setup(false);
    fake.block_start.store(true, Ordering::SeqCst);
    let start = tokio::spawn({
        let adapter = adapter.clone();
        async move { adapter.start(id(1)).await }
    });
    fake.entered.notified().await;
    assert_eq!(
        adapter.start(id(2)).await,
        Err(ControlError::ResourceDenied)
    );
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
    fake.block_start.store(false, Ordering::SeqCst);
    fake.release.add_permits(1);
    start.await.unwrap().unwrap();
    adapter.stop(id(1)).await.unwrap();
    adapter.start(id(2)).await.unwrap();
    assert_eq!(fake.starts.load(Ordering::SeqCst), 2);
}
#[tokio::test]
async fn missing_metrics_and_foreign_owner_never_mutate_docker() {
    let (adapter, fake, missing) = setup(false);
    missing.store(true, Ordering::SeqCst);
    assert_eq!(
        adapter.start(id(1)).await,
        Err(ControlError::ResourceDenied)
    );
    assert_eq!(
        adapter.inspect(id(1), id(100)).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(
        adapter.reconcile_project(id(1), id(100)).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(adapter.start(id(100)).await, Err(ControlError::NotFound));
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
}
#[tokio::test]
async fn start_error_retains_reservation_until_explicit_quiescent_recovery() {
    let (adapter, fake, _) = setup(false);
    fake.fail_start.store(true, Ordering::SeqCst);
    assert_eq!(
        adapter.start(id(1)).await,
        Err(ControlError::DockerUnavailable)
    );
    assert_eq!(
        adapter.inspect(id(1), id(99)).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        adapter.start(id(2)).await,
        Err(ControlError::ResourceDenied)
    );
    assert_eq!(
        adapter.start(id(1)).await,
        Err(ControlError::NeedsReconcile)
    );
    // Fake operation is complete, so external quiescence is known here.
    adapter.reconcile_project(id(1), id(99)).await.unwrap();
    adapter.stop(id(1)).await.unwrap();
    fake.fail_start.store(false, Ordering::SeqCst);
    adapter.start(id(2)).await.unwrap();
}
#[tokio::test]
async fn uncertain_stop_retains_budget_even_when_daemon_reports_stopped() {
    let (adapter, fake, _) = setup(true);
    fake.fail_stop.store(true, Ordering::SeqCst);
    assert_eq!(
        adapter.stop(id(1)).await,
        Err(ControlError::DockerUnavailable)
    );
    assert_eq!(
        adapter.inspect(id(1), id(99)).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        adapter.start(id(1)).await,
        Err(ControlError::NeedsReconcile)
    );
    adapter.reconcile_project(id(1), id(99)).await.unwrap();
    adapter.start(id(2)).await.unwrap();
}
#[tokio::test]
async fn cancelling_start_keeps_reservation_and_requires_recovery() {
    let (adapter, fake, _) = setup(false);
    fake.block_start.store(true, Ordering::SeqCst);
    let start = tokio::spawn({
        let adapter = adapter.clone();
        async move { adapter.start(id(1)).await }
    });
    fake.entered.notified().await;
    start.abort();
    let _ = start.await;
    assert_eq!(
        adapter.inspect(id(1), id(99)).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        adapter.start(id(2)).await,
        Err(ControlError::ResourceDenied)
    );
    // Fake operation was cancelled before setting Running; recovery may release.
    adapter.reconcile_project(id(1), id(99)).await.unwrap();
    fake.block_start.store(false, Ordering::SeqCst);
    adapter.start(id(2)).await.unwrap();
}
#[tokio::test]
async fn unaccounted_running_container_is_not_given_a_free_reservation() {
    let (adapter, fake, _) = setup(false);
    fake.running.lock().unwrap().insert(id(1), true);
    assert_eq!(
        adapter.inspect(id(1), id(99)).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        adapter.start(id(1)).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        adapter.reconcile_project(id(1), id(99)).await,
        Err(ControlError::NeedsReconcile)
    );
}
#[test]
fn inventory_rejects_mismatched_profiles_and_unregistered_companions() {
    let project = VerifiedProject {
        project: id(1),
        owner: id(99),
        request: request(2),
        running: false,
    };
    let result = Adapter::from_verified_inventory(
        Operations(Arc::new(Fake::new())),
        Source(Arc::new(AtomicBool::new(false))),
        ledger(),
        vec![project],
        vec![],
        2,
    );
    assert!(matches!(result, Err(InventoryError::Invalid)));
}

#[tokio::test]
async fn cancelled_blocking_reservation_stores_token_before_releasing_operation_lock() {
    struct BlockingSource {
        block_once: AtomicBool,
        entered: Arc<Notify>,
        gate: Arc<(Mutex<bool>, std::sync::Condvar)>,
    }
    impl Metrics for BlockingSource {
        fn read(&self) -> Result<Observation, MetricError> {
            if self.block_once.swap(false, Ordering::SeqCst) {
                self.entered.notify_one();
                let (lock, condition) = &*self.gate;
                let mut released = lock.lock().unwrap();
                while !*released {
                    released = condition.wait(released).unwrap();
                }
            }
            Ok(observation())
        }
    }
    let fake = Arc::new(Fake::new());
    let entered = Arc::new(Notify::new());
    let gate = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
    struct ReleaseOnDrop(Arc<(Mutex<bool>, std::sync::Condvar)>);
    impl Drop for ReleaseOnDrop {
        fn drop(&mut self) {
            *self.0 .0.lock().unwrap() = true;
            self.0 .1.notify_one();
        }
    }
    let _cleanup = ReleaseOnDrop(gate.clone());
    let inventory = (1..=2)
        .map(|p| VerifiedProject {
            project: id(p),
            owner: id(99),
            request: request(p),
            running: false,
        })
        .collect();
    let adapter = BudgetedOperations::from_verified_inventory(
        Operations(fake.clone()),
        BlockingSource {
            block_once: AtomicBool::new(true),
            entered: entered.clone(),
            gate: gate.clone(),
        },
        ledger(),
        inventory,
        vec![],
        1,
    )
    .unwrap();
    let start = tokio::spawn({
        let adapter = adapter.clone();
        async move { adapter.start(id(1)).await }
    });
    entered.notified().await;
    start.abort();
    let _ = start.await;
    // The blocking task, not its cancelled waiter, owns the worker slot.
    assert_eq!(
        tokio::time::timeout(std::time::Duration::from_secs(3), adapter.start(id(2)))
            .await
            .unwrap(),
        Err(ControlError::Busy)
    );
    *gate.0.lock().unwrap() = true;
    gate.1.notify_one();
    assert_eq!(
        adapter.inspect(id(1), id(99)).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        adapter.start(id(2)).await,
        Err(ControlError::ResourceDenied)
    );
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
    adapter.reconcile_project(id(1), id(99)).await.unwrap();
    adapter.start(id(2)).await.unwrap();
}

#[tokio::test]
async fn failed_post_start_confirmation_is_never_safe_to_retry() {
    for error in [
        ControlError::Busy,
        ControlError::ResourceDenied,
        ControlError::DockerUnavailable,
    ] {
        let (adapter, fake, _) = setup(false);
        *fake.post_start_inspect_error.lock().unwrap() = Some(error);
        assert_eq!(
            adapter.start(id(1)).await,
            Err(ControlError::NeedsReconcile)
        );
        assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
        assert_eq!(fake.running.lock().unwrap().get(&id(1)), Some(&true));
        // Inspection capacity has recovered, but that cannot silently turn an
        // uncertain accepted mutation into a retry or a released reservation.
        *fake.post_start_inspect_error.lock().unwrap() = None;
        assert_eq!(
            adapter.inspect(id(1), id(99)).await,
            Err(ControlError::NeedsReconcile)
        );
        assert_eq!(
            adapter.start(id(1)).await,
            Err(ControlError::NeedsReconcile)
        );
        assert_eq!(
            adapter.start(id(2)).await,
            Err(ControlError::ResourceDenied)
        );
        assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
        // The mock has finished all operations: this is explicit quiescent
        // recovery, followed by confirmed stop, before capacity is reused.
        adapter.reconcile_project(id(1), id(99)).await.unwrap();
        adapter.stop(id(1)).await.unwrap();
        adapter.start(id(2)).await.unwrap();
        assert_eq!(fake.starts.load(Ordering::SeqCst), 2);
    }
}
