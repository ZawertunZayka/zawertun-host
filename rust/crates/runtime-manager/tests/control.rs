use std::{
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::{Notify, Semaphore};
use uuid::Uuid;
use zawertun_project_lifecycle::{Desired, LeaseKind, Next};
use zawertun_runtime_inspector::intent::StartGuard;
use zawertun_runtime_inspector::{
    control::{ContainerOperations, ControlError, RuntimeControl},
    ProjectState,
};
use zawertun_scheduler::Scheduler;

const WAIT: Duration = Duration::from_secs(3);
fn owner() -> Uuid {
    Uuid::from_u128(1)
}
fn project() -> Uuid {
    Uuid::from_u128(2)
}

struct Fake {
    authorized: AtomicBool,
    guard_calls: AtomicUsize,
    block_guard_call: AtomicUsize,
    guard_entered: Notify,
    guard_release: Semaphore,
    directory: tempfile::TempDir,
    running: AtomicBool,
    fail_start: AtomicBool,
    block_inspect: AtomicBool,
    fail_inspect: AtomicBool,
    fail_stop: AtomicBool,
    panic_start: AtomicBool,
    starts: AtomicUsize,
    stops: AtomicUsize,
    entered: Notify,
    block_start: AtomicBool,
    release: Semaphore,
    block_stop: AtomicBool,
    stop_entered: Notify,
}
impl Default for Fake {
    fn default() -> Self {
        Self {
            authorized: AtomicBool::new(true),
            guard_calls: AtomicUsize::new(0),
            block_guard_call: AtomicUsize::new(0),
            guard_entered: Notify::new(),
            guard_release: Semaphore::new(0),
            directory: tempfile::tempdir().unwrap(),
            running: AtomicBool::new(false),
            fail_start: AtomicBool::new(false),
            block_inspect: AtomicBool::new(false),
            fail_inspect: AtomicBool::new(false),
            fail_stop: AtomicBool::new(false),
            panic_start: AtomicBool::new(false),
            starts: AtomicUsize::new(0),
            stops: AtomicUsize::new(0),
            entered: Notify::new(),
            block_start: AtomicBool::new(false),
            release: Semaphore::new(0),
            block_stop: AtomicBool::new(false),
            stop_entered: Notify::new(),
        }
    }
}
#[derive(Clone)]
struct Adapter(Arc<Fake>);
#[derive(Clone)]
struct Guard(Arc<Fake>);
impl StartGuard for Guard {
    async fn authorize_start(&self, _: Uuid, _: Uuid) -> Result<(), ControlError> {
        let call = self.0.guard_calls.fetch_add(1, Ordering::SeqCst) + 1;
        if self.0.block_guard_call.load(Ordering::SeqCst) == call {
            self.0.guard_entered.notify_one();
            self.0.guard_release.acquire().await.unwrap().forget();
        }
        if self.0.authorized.load(Ordering::SeqCst) {
            Ok(())
        } else {
            Err(ControlError::Disabled)
        }
    }
}
impl ContainerOperations for Adapter {
    async fn inspect(&self, _: Uuid, supplied_owner: Uuid) -> Result<ProjectState, ControlError> {
        if supplied_owner != owner() {
            return Err(ControlError::NotFound);
        }
        if self.0.block_inspect.swap(false, Ordering::SeqCst) {
            self.0.entered.notify_one();
            self.0.release.acquire().await.unwrap().forget();
        }
        if self.0.fail_inspect.load(Ordering::SeqCst) {
            return Err(ControlError::DockerUnavailable);
        }
        let running = self.0.running.load(Ordering::SeqCst);
        Ok(ProjectState {
            running,
            status: if running { "running" } else { "exited" }.into(),
            exit_code: 0,
        })
    }
    async fn start(&self, _: Uuid) -> Result<(), ControlError> {
        self.0.starts.fetch_add(1, Ordering::SeqCst);
        self.0.entered.notify_one();
        if self.0.block_start.load(Ordering::SeqCst) {
            self.0.release.acquire().await.unwrap().forget();
        }
        // Simulates Docker accepting the mutation but losing its response.
        self.0.running.store(true, Ordering::SeqCst);
        assert!(
            !self.0.panic_start.load(Ordering::SeqCst),
            "injected supervisor panic"
        );
        if self.0.fail_start.load(Ordering::SeqCst) {
            Err(ControlError::DockerUnavailable)
        } else {
            Ok(())
        }
    }
    async fn stop(&self, _: Uuid) -> Result<(), ControlError> {
        self.0.stops.fetch_add(1, Ordering::SeqCst);
        self.0.stop_entered.notify_one();
        if self.0.block_stop.load(Ordering::SeqCst) {
            self.0.release.acquire().await.unwrap().forget();
        }
        self.0.running.store(false, Ordering::SeqCst);
        if self.0.fail_stop.load(Ordering::SeqCst) {
            Err(ControlError::DockerUnavailable)
        } else {
            Ok(())
        }
    }
}
async fn setup() -> (RuntimeControl<Adapter, Guard>, Arc<Fake>, Scheduler) {
    use std::os::unix::fs::PermissionsExt;
    let fake = Arc::new(Fake::default());
    std::fs::set_permissions(
        fake.directory.path(),
        std::fs::Permissions::from_mode(0o700),
    )
    .unwrap();
    let scheduler = Scheduler::new_fair(1, 4, WAIT, 4).unwrap();
    let directory = std::fs::File::open(fake.directory.path()).unwrap();
    let writer = zawertun_runtime_inspector::writer_lock::WriterLock::acquire(&directory).unwrap();
    let control = RuntimeControl::new(
        Adapter(fake.clone()),
        scheduler.clone(),
        writer,
        Guard(fake.clone()),
    );
    control
        .register(owner(), project(), Desired::Enabled)
        .await
        .unwrap();
    (control, fake, scheduler)
}

#[tokio::test]
async fn recovery_is_required_and_manual_stop_requires_explicit_enable() {
    let (control, fake, _) = setup().await;
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        control.reconcile(owner(), project()).await,
        Ok(Next::Sleeping)
    );
    control.start(owner(), project(), WAIT).await.unwrap();
    control.start(owner(), project(), WAIT).await.unwrap();
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
    control.stop(owner(), project()).await.unwrap();
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::Disabled)
    );
    control.enable(owner(), project()).await.unwrap();
    control.start(owner(), project(), WAIT).await.unwrap();
    assert_eq!(fake.starts.load(Ordering::SeqCst), 2);
    assert_eq!(fake.stops.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn every_lease_prevents_stop_and_new_leases_are_denied_after_manual_stop() {
    for kind in [
        LeaseKind::Http,
        LeaseKind::Sftp,
        LeaseKind::Terminal,
        LeaseKind::Background,
    ] {
        let (control, fake, _) = setup().await;
        control.reconcile(owner(), project()).await.unwrap();
        control.start(owner(), project(), WAIT).await.unwrap();
        let lease = control.acquire(owner(), project(), kind).await.unwrap();
        assert_eq!(
            control.stop(owner(), project()).await,
            Err(ControlError::ActiveLeases)
        );
        assert!(matches!(
            control.acquire(owner(), project(), kind).await,
            Err(ControlError::Disabled)
        ));
        assert_eq!(fake.stops.load(Ordering::SeqCst), 0);
        drop(lease);
        control.stop(owner(), project()).await.unwrap();
        assert!(!fake.running.load(Ordering::SeqCst));
    }
}

#[tokio::test]
async fn transport_error_keeps_runtime_unknown_until_explicit_recovery() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    fake.fail_start.store(true, Ordering::SeqCst);
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::OperationFailed)
    );
    assert!(fake.running.load(Ordering::SeqCst));
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::NeedsReconcile)
    );
    assert!(matches!(
        control.acquire(owner(), project(), LeaseKind::Http).await,
        Err(ControlError::NeedsReconcile)
    ));
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
    assert_eq!(control.reconcile(owner(), project()).await, Ok(Next::Ready));
    let _lease = control
        .acquire(owner(), project(), LeaseKind::Http)
        .await
        .unwrap();
}

#[tokio::test]
async fn queued_wake_is_invalidated_by_manual_stop_even_after_reenable() {
    let (control, fake, scheduler) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    let blocker = Arc::new(Semaphore::new(0));
    let entered = Arc::new(Notify::new());
    let task = tokio::spawn({
        let scheduler = scheduler.clone();
        let blocker = blocker.clone();
        let entered = entered.clone();
        async move {
            scheduler
                .start_for(owner(), Uuid::from_u128(10), WAIT, move || async move {
                    entered.notify_one();
                    blocker.acquire().await.unwrap().forget();
                    Ok(())
                })
                .await
        }
    });
    entered.notified().await;
    let wake = tokio::spawn({
        let control = control.clone();
        async move { control.start(owner(), project(), WAIT).await }
    });
    tokio::time::timeout(WAIT, async {
        while scheduler.pending().await != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    control.stop(owner(), project()).await.unwrap();
    control.enable(owner(), project()).await.unwrap();
    blocker.add_permits(1);
    task.await.unwrap().unwrap();
    assert_eq!(wake.await.unwrap(), Err(ControlError::OperationFailed));
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
    control.start(owner(), project(), WAIT).await.unwrap();
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn stop_during_start_compensates_after_start_finishes() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    fake.block_start.store(true, Ordering::SeqCst);
    let wake = tokio::spawn({
        let control = control.clone();
        async move { control.start(owner(), project(), WAIT).await }
    });
    fake.entered.notified().await;
    let stop = tokio::spawn({
        let control = control.clone();
        async move { control.stop(owner(), project()).await }
    });
    tokio::time::timeout(WAIT, async {
        loop {
            if matches!(
                control.start(owner(), project(), Duration::ZERO).await,
                Err(ControlError::Disabled)
            ) {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    fake.release.add_permits(1);
    assert_eq!(wake.await.unwrap(), Err(ControlError::OperationFailed));
    stop.await.unwrap().unwrap();
    assert!(!fake.running.load(Ordering::SeqCst));
    assert_eq!(fake.stops.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn caller_abort_does_not_cancel_admitted_stop() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    control.start(owner(), project(), WAIT).await.unwrap();
    fake.block_stop.store(true, Ordering::SeqCst);
    let stop = tokio::spawn({
        let control = control.clone();
        async move { control.stop(owner(), project()).await }
    });
    fake.stop_entered.notified().await;
    stop.abort();
    fake.release.add_permits(1);
    // reconcile waits behind the detached operation, and therefore observes its completion.
    assert_eq!(
        control.reconcile(owner(), project()).await,
        Ok(Next::ManualStopped)
    );
    assert!(!fake.running.load(Ordering::SeqCst));
}

#[tokio::test]
async fn foreign_owner_and_duplicate_registration_cannot_reset_manual_state() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    control.stop(owner(), project()).await.unwrap();
    assert_eq!(
        control.register(owner(), project(), Desired::Enabled).await,
        Err(ControlError::InvalidState)
    );
    let other = Uuid::from_u128(99);
    assert_eq!(
        control.start(other, project(), WAIT).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(
        control.stop(other, project()).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(
        control.enable(other, project()).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(
        control.reconcile(other, project()).await,
        Err(ControlError::NotFound)
    );
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
    assert_eq!(fake.stops.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn idle_stop_preserves_intent_and_refuses_recent_or_active_projects() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    control.start(owner(), project(), WAIT).await.unwrap();
    assert_eq!(
        control.idle_stop(owner(), project()).await,
        Err(ControlError::IdleTooSoon)
    );
    for kind in [
        LeaseKind::Http,
        LeaseKind::Sftp,
        LeaseKind::Terminal,
        LeaseKind::Background,
    ] {
        let lease = control.acquire(owner(), project(), kind).await.unwrap();
        assert_eq!(
            control.idle_stop(owner(), project()).await,
            Err(ControlError::ActiveLeases)
        );
        drop(lease);
    }
    let _lease = control
        .acquire(owner(), project(), LeaseKind::Http)
        .await
        .unwrap();
    assert_eq!(fake.stops.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn failed_stop_preserves_unknown_and_manual_intent_until_reconciliation() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    control.start(owner(), project(), WAIT).await.unwrap();
    fake.fail_stop.store(true, Ordering::SeqCst);
    assert_eq!(
        control.stop(owner(), project()).await,
        Err(ControlError::DockerUnavailable)
    );
    control.enable(owner(), project()).await.unwrap();
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(
        control.reconcile(owner(), project()).await,
        Ok(Next::Sleeping)
    );
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn supervisor_panic_closes_admissions_until_recovery() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    fake.panic_start.store(true, Ordering::SeqCst);
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::OperationPanicked)
    );
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::NeedsReconcile)
    );
    assert_eq!(control.reconcile(owner(), project()).await, Ok(Next::Ready));
}

#[tokio::test]
async fn failed_recovery_does_not_leave_old_running_state_available_to_leases() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    control.start(owner(), project(), WAIT).await.unwrap();
    fake.fail_inspect.store(true, Ordering::SeqCst);
    assert_eq!(
        control.reconcile(owner(), project()).await,
        Err(ControlError::DockerUnavailable)
    );
    assert!(matches!(
        control.acquire(owner(), project(), LeaseKind::Http).await,
        Err(ControlError::NeedsReconcile)
    ));
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::NeedsReconcile)
    );
}

#[tokio::test]
async fn caller_abort_does_not_cancel_admitted_start_or_free_transition() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    fake.block_start.store(true, Ordering::SeqCst);
    let wake = tokio::spawn({
        let control = control.clone();
        async move { control.start(owner(), project(), WAIT).await }
    });
    fake.entered.notified().await;
    wake.abort();
    assert!(control
        .acquire(owner(), project(), LeaseKind::Http)
        .await
        .is_err());
    fake.release.add_permits(1);
    assert_eq!(control.reconcile(owner(), project()).await, Ok(Next::Ready));
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn writer_lock_survives_all_handles_being_dropped_during_admitted_start() {
    use zawertun_runtime_inspector::writer_lock::WriterLock;
    let (control, fake, scheduler) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    fake.block_start.store(true, Ordering::SeqCst);
    let directory = std::fs::File::open(fake.directory.path()).unwrap();
    let wake = tokio::spawn({
        let control = control.clone();
        async move { control.start(owner(), project(), WAIT).await }
    });
    fake.entered.notified().await;
    wake.abort();
    let _ = wake.await;
    drop(control);
    drop(scheduler);
    assert!(WriterLock::acquire(&directory).is_err());
    fake.release.add_permits(1);
    tokio::time::timeout(WAIT, async {
        loop {
            match WriterLock::acquire(&directory) {
                Ok(writer) => {
                    drop(writer);
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    tokio::task::yield_now().await
                }
                Err(error) => panic!("unexpected writer lock error: {error}"),
            }
        }
    })
    .await
    .unwrap();
    assert!(fake.running.load(Ordering::SeqCst));
}

#[tokio::test]
async fn writer_lock_survives_detached_stop_until_docker_work_finishes() {
    use zawertun_runtime_inspector::writer_lock::WriterLock;
    let (control, fake, scheduler) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    control.start(owner(), project(), WAIT).await.unwrap();
    fake.block_stop.store(true, Ordering::SeqCst);
    let directory = std::fs::File::open(fake.directory.path()).unwrap();
    let stop = tokio::spawn({
        let control = control.clone();
        async move { control.stop(owner(), project()).await }
    });
    fake.stop_entered.notified().await;
    stop.abort();
    let _ = stop.await;
    drop(control);
    drop(scheduler);
    assert!(WriterLock::acquire(&directory).is_err());
    fake.release.add_permits(1);
    tokio::time::timeout(WAIT, async {
        loop {
            match WriterLock::acquire(&directory) {
                Ok(writer) => {
                    drop(writer);
                    break;
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    tokio::task::yield_now().await
                }
                Err(error) => panic!("unexpected writer lock error: {error}"),
            }
        }
    })
    .await
    .unwrap();
    assert!(!fake.running.load(Ordering::SeqCst));
}

#[tokio::test]
async fn stale_enable_response_cannot_override_concurrent_manual_stop() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    // The enabled database response is delayed while a newer local stop arrives.
    fake.block_guard_call.store(1, Ordering::SeqCst);
    let enable = tokio::spawn({
        let control = control.clone();
        async move { control.enable(owner(), project()).await }
    });
    fake.guard_entered.notified().await;
    let stop = tokio::spawn({
        let control = control.clone();
        async move { control.stop(owner(), project()).await }
    });
    tokio::time::timeout(WAIT, async {
        loop {
            if matches!(
                control.acquire(owner(), project(), LeaseKind::Http).await,
                Err(ControlError::Disabled)
            ) {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    fake.guard_release.add_permits(1);
    assert_eq!(enable.await.unwrap(), Err(ControlError::Disabled));
    stop.await.unwrap().unwrap();
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::Disabled)
    );
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn final_guard_denial_before_mutation_keeps_verified_stopped_state() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    // Third check runs after a lifecycle ticket exists but before Docker start.
    fake.block_guard_call.store(3, Ordering::SeqCst);
    let wake = tokio::spawn({
        let control = control.clone();
        async move { control.start(owner(), project(), WAIT).await }
    });
    fake.guard_entered.notified().await;
    fake.authorized.store(false, Ordering::SeqCst);
    fake.guard_release.add_permits(1);
    assert_eq!(wake.await.unwrap(), Err(ControlError::OperationFailed));
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
    fake.authorized.store(true, Ordering::SeqCst);
    // No reconcile is necessary: no privileged mutation was attempted.
    control.start(owner(), project(), WAIT).await.unwrap();
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn manual_stop_during_final_guard_prevents_docker_mutation() {
    let (control, fake, _) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    fake.block_guard_call.store(3, Ordering::SeqCst);
    let wake = tokio::spawn({
        let control = control.clone();
        async move { control.start(owner(), project(), WAIT).await }
    });
    fake.guard_entered.notified().await;
    let stop = tokio::spawn({
        let control = control.clone();
        async move { control.stop(owner(), project()).await }
    });
    tokio::time::timeout(WAIT, async {
        loop {
            if matches!(
                control.acquire(owner(), project(), LeaseKind::Http).await,
                Err(ControlError::Disabled)
            ) {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    fake.guard_release.add_permits(1);
    assert_eq!(wake.await.unwrap(), Err(ControlError::OperationFailed));
    stop.await.unwrap().unwrap();
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
    assert_eq!(fake.stops.load(Ordering::SeqCst), 0);
    assert_eq!(
        control.start(owner(), project(), WAIT).await,
        Err(ControlError::Disabled)
    );
}

#[tokio::test]
async fn changed_durable_intent_during_queue_wait_denies_docker_start() {
    let (control, fake, scheduler) = setup().await;
    control.reconcile(owner(), project()).await.unwrap();
    let blocker = Arc::new(Semaphore::new(0));
    let entered = Arc::new(Notify::new());
    let task = tokio::spawn({
        let scheduler = scheduler.clone();
        let blocker = blocker.clone();
        let entered = entered.clone();
        async move {
            scheduler
                .start_for(owner(), Uuid::from_u128(10), WAIT, move || async move {
                    entered.notify_one();
                    blocker.acquire().await.unwrap().forget();
                    Ok(())
                })
                .await
        }
    });
    entered.notified().await;
    let wake = tokio::spawn({
        let control = control.clone();
        async move { control.start(owner(), project(), WAIT).await }
    });
    tokio::time::timeout(WAIT, async {
        while scheduler.pending().await != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    fake.authorized.store(false, Ordering::SeqCst);
    blocker.add_permits(1);
    task.await.unwrap().unwrap();
    assert_eq!(wake.await.unwrap(), Err(ControlError::OperationFailed));
    assert_eq!(fake.starts.load(Ordering::SeqCst), 0);
    fake.authorized.store(true, Ordering::SeqCst);
    control.start(owner(), project(), WAIT).await.unwrap();
    assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn parallel_requests_wait_for_verified_identity_without_reusing_stale_running() {
    for fail in [false, true] {
        let (control, fake, _) = setup().await;
        control.reconcile(owner(), project()).await.unwrap();
        control.start(owner(), project(), WAIT).await.unwrap();
        fake.entered.notified().await; // initial Docker start
        fake.block_inspect.store(true, Ordering::SeqCst);
        let wake = tokio::spawn({
            let control = control.clone();
            async move { control.start(owner(), project(), WAIT).await }
        });
        tokio::time::timeout(WAIT, fake.entered.notified())
            .await
            .unwrap();
        assert_eq!(
            control.start(owner(), project(), Duration::ZERO).await,
            Err(ControlError::Busy)
        );
        let (lease, second, ()) = tokio::join!(
            control.acquire(owner(), project(), LeaseKind::Http),
            control.start(owner(), project(), WAIT),
            async {
                tokio::task::yield_now().await;
                fake.fail_inspect.store(fail, Ordering::SeqCst);
                fake.release.add_permits(1);
            }
        );
        let first = wake.await.unwrap();
        if fail {
            assert!(first.is_err());
            assert!(matches!(lease, Err(ControlError::NeedsReconcile)));
            assert_eq!(second, Err(ControlError::NeedsReconcile));
        } else {
            first.unwrap();
            second.unwrap();
            assert!(lease.is_ok());
        }
        assert_eq!(fake.starts.load(Ordering::SeqCst), 1);
    }
}
