//! Composition regression: a capacity refusal must not poison future wakes.
use std::{
    collections::HashMap,
    os::unix::fs::PermissionsExt,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::sync::{Notify, Semaphore};
use uuid::Uuid;
use zawertun_project_lifecycle::{Desired, LeaseKind};
use zawertun_resource_policy::{
    cgroups::CgroupSnapshot,
    reservations::{Kind, Ledger, Observation, Request, ResourceId},
    MetricError, Policy, Pressure, Snapshot,
};
use zawertun_runtime_inspector::{
    budget::{BudgetedOperations, Metrics, VerifiedProject},
    control::{ContainerOperations, ControlError, RuntimeControl},
    intent::StartGuard,
    writer_lock::WriterLock,
    ProjectState,
};
use zawertun_scheduler::Scheduler;
const MIB: u64 = 1024 * 1024;
fn id(n: u128) -> Uuid {
    Uuid::from_u128(n)
}
struct Source;
impl Metrics for Source {
    fn read(&self) -> Result<Observation, MetricError> {
        const P:&str="some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n";
        let p = Pressure {
            some_avg10: 0.0,
            full_avg10: Some(0.0),
        };
        Ok(Observation {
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
        })
    }
}
struct Fake {
    running: Mutex<HashMap<Uuid, bool>>,
    block: AtomicBool,
    entered: Notify,
    release: Semaphore,
}
#[derive(Clone)]
struct Operations(Arc<Fake>);
impl ContainerOperations for Operations {
    async fn inspect(&self, p: Uuid, o: Uuid) -> Result<ProjectState, ControlError> {
        if o != id(99) {
            return Err(ControlError::NotFound);
        }
        let running = *self.0.running.lock().unwrap().get(&p).unwrap_or(&false);
        Ok(ProjectState {
            running,
            status: if running { "running" } else { "exited" }.into(),
            exit_code: 0,
        })
    }
    async fn start(&self, p: Uuid) -> Result<(), ControlError> {
        self.0.entered.notify_one();
        if self.0.block.load(Ordering::SeqCst) {
            self.0.release.acquire().await.unwrap().forget();
        }
        self.0.running.lock().unwrap().insert(p, true);
        Ok(())
    }
    async fn stop(&self, p: Uuid) -> Result<(), ControlError> {
        self.0.running.lock().unwrap().insert(p, false);
        Ok(())
    }
}
struct Guard;
impl StartGuard for Guard {
    async fn authorize_start(&self, p: Uuid, o: Uuid) -> Result<(), ControlError> {
        if o == id(99) && [id(1), id(2)].contains(&p) {
            Ok(())
        } else {
            Err(ControlError::NotFound)
        }
    }
}
#[tokio::test]
async fn resource_denial_is_retryable_after_another_project_stops_without_reconcile() {
    let fake = Arc::new(Fake {
        running: Mutex::new(HashMap::new()),
        block: AtomicBool::new(true),
        entered: Notify::new(),
        release: Semaphore::new(0),
    });
    let ledger = Ledger::new(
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
    .unwrap();
    let inventory = (1..=2)
        .map(|p| VerifiedProject {
            project: id(p),
            owner: id(99),
            request: Request {
                resource: ResourceId {
                    project: *id(p).as_bytes(),
                    kind: Kind::Project,
                },
                memory_bytes: 256 * MIB,
                cpu_millis: 100,
            },
            running: false,
        })
        .collect();
    let operations = BudgetedOperations::from_verified_inventory(
        Operations(fake.clone()),
        Source,
        ledger,
        inventory,
        vec![],
        2,
    )
    .unwrap();
    let directory = tempfile::tempdir().unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let writer = WriterLock::acquire(&std::fs::File::open(directory.path()).unwrap()).unwrap();
    let controller = RuntimeControl::new(
        operations,
        Scheduler::new_fair(2, 2, Duration::from_secs(3), 4).unwrap(),
        writer,
        Guard,
    );
    for p in [id(1), id(2)] {
        controller
            .register(id(99), p, Desired::Enabled)
            .await
            .unwrap();
        controller.reconcile(id(99), p).await.unwrap();
    }
    let first = tokio::spawn({
        let controller = controller.clone();
        async move {
            controller
                .start(id(99), id(1), Duration::from_secs(3))
                .await
        }
    });
    fake.entered.notified().await;
    assert_eq!(
        controller
            .start(id(99), id(2), Duration::from_secs(3))
            .await,
        Err(ControlError::OperationFailed)
    );
    fake.block.store(false, Ordering::SeqCst);
    fake.release.add_permits(1);
    first.await.unwrap().unwrap();
    controller.stop(id(99), id(1)).await.unwrap();
    // No reconcile/enable call for project 2: known capacity denial is retryable.
    controller
        .start(id(99), id(2), Duration::from_secs(3))
        .await
        .unwrap();
    let _lease = controller
        .acquire(id(99), id(2), LeaseKind::Http)
        .await
        .unwrap();
    assert!(!fake.running.lock().unwrap()[&id(1)]);
    assert!(fake.running.lock().unwrap()[&id(2)]);
}
