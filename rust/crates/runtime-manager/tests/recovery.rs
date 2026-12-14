//! Startup correctness with fake read-only sources, not a Docker crash test.
use std::{
    collections::{HashMap, VecDeque},
    fs::File,
    os::unix::fs::PermissionsExt,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::sync::{Notify, Semaphore};
use uuid::Uuid;
use zawertun_project_lifecycle::{LeaseKind, Next};
use zawertun_runtime_inspector::{
    control::{ContainerOperations, ControlError},
    intent::StartGuard,
    recovery::{RecoveryConfig, RecoveryError, RecoveryPlan, RecoverySource, RecoveryTarget},
    writer_lock::WriterLock,
    ProjectState,
};
use zawertun_runtime_store::{Desired, Error as StoreError, Intent, Version};
use zawertun_scheduler::Scheduler;

fn owner() -> Uuid {
    Uuid::from_u128(100)
}
fn intent(project: u128, desired: Desired, eligible: bool) -> Intent {
    Intent {
        project: Uuid::from_u128(project),
        owner: owner(),
        desired,
        eligible,
        version: Version {
            epoch: Uuid::from_u128(200),
            revision: 0,
        },
    }
}
fn targets(rows: &[Intent]) -> Vec<RecoveryTarget> {
    rows.iter()
        .map(|i| RecoveryTarget {
            project: i.project,
            owner: i.owner,
        })
        .collect()
}
fn scheduler() -> Scheduler {
    Scheduler::new(1, 16, Duration::from_secs(5)).unwrap()
}
fn lock() -> (tempfile::TempDir, WriterLock) {
    let directory = tempfile::tempdir().unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let lease = WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap();
    (directory, lease)
}
struct Guard;
impl StartGuard for Guard {
    async fn authorize_start(&self, _: Uuid, _: Uuid) -> Result<(), ControlError> {
        Ok(())
    }
}
struct SourceState {
    snapshot: Mutex<Vec<Intent>>,
    pages: Mutex<VecDeque<Result<Vec<Intent>, StoreError>>>,
    calls: Mutex<Vec<(Uuid, i64)>>,
    blocked: bool,
    entered: Notify,
    release: Semaphore,
}
#[derive(Clone)]
struct Source(Arc<SourceState>);
impl std::ops::Deref for Source {
    type Target = SourceState;
    fn deref(&self) -> &SourceState {
        &self.0
    }
}
impl Source {
    fn new(pages: Vec<Result<Vec<Intent>, StoreError>>, blocked: bool) -> Self {
        Self(Arc::new(SourceState {
            snapshot: Mutex::new(pages.iter().flatten().flatten().copied().collect()),
            pages: Mutex::new(pages.into()),
            calls: Mutex::new(vec![]),
            blocked,
            entered: Notify::new(),
            release: Semaphore::new(0),
        }))
    }
}
impl RecoverySource for Source {
    async fn verify(&self, expected: &[Intent]) -> Result<(), StoreError> {
        if *self.snapshot.lock().unwrap() != expected {
            return Err(StoreError::StaleVersion);
        }
        Ok(())
    }

    async fn page(&self, after: Uuid, limit: i64) -> Result<Vec<Intent>, StoreError> {
        self.calls.lock().unwrap().push((after, limit));
        if self.blocked {
            self.entered.notify_one();
            self.release.acquire().await.unwrap().forget();
        }
        self.pages.lock().unwrap().pop_front().unwrap_or(Ok(vec![]))
    }
}
struct OperationsState {
    states: Mutex<HashMap<Uuid, bool>>,
    inspections: AtomicUsize,
    starts: AtomicUsize,
    stops: AtomicUsize,
    inspect_error: Option<ControlError>,
    error_after: AtomicUsize,
    blocked: bool,
    entered: Notify,
    release: Semaphore,
}
#[derive(Clone)]
struct Operations(Arc<OperationsState>);
impl std::ops::Deref for Operations {
    type Target = OperationsState;
    fn deref(&self) -> &OperationsState {
        &self.0
    }
}
impl Operations {
    fn new(rows: &[Intent], running: bool, blocked: bool, error: Option<ControlError>) -> Self {
        Self(Arc::new(OperationsState {
            states: Mutex::new(rows.iter().map(|i| (i.project, running)).collect()),
            inspections: AtomicUsize::new(0),
            starts: AtomicUsize::new(0),
            stops: AtomicUsize::new(0),
            inspect_error: error,
            error_after: AtomicUsize::new(0),
            blocked,
            entered: Notify::new(),
            release: Semaphore::new(0),
        }))
    }
    fn assert_read_only(&self) {
        assert_eq!(self.starts.load(Ordering::SeqCst), 0);
        assert_eq!(self.stops.load(Ordering::SeqCst), 0);
    }
}
impl ContainerOperations for Operations {
    async fn inspect(
        &self,
        project: Uuid,
        actual_owner: Uuid,
    ) -> Result<ProjectState, ControlError> {
        let previous = self.inspections.fetch_add(1, Ordering::SeqCst);
        if actual_owner != owner() {
            return Err(ControlError::NotFound);
        }
        if self.blocked {
            self.entered.notify_one();
            self.release.acquire().await.unwrap().forget();
        }
        if let Some(error) = self.inspect_error {
            if previous >= self.error_after.load(Ordering::SeqCst) {
                return Err(error);
            }
        }
        let running = *self
            .states
            .lock()
            .unwrap()
            .get(&project)
            .ok_or(ControlError::NotFound)?;
        Ok(ProjectState {
            running,
            status: if running { "running" } else { "exited" }.into(),
            exit_code: 0,
        })
    }
    async fn start(&self, project: Uuid) -> Result<(), ControlError> {
        self.starts.fetch_add(1, Ordering::SeqCst);
        self.states.lock().unwrap().insert(project, true);
        Ok(())
    }
    async fn stop(&self, project: Uuid) -> Result<(), ControlError> {
        self.stops.fetch_add(1, Ordering::SeqCst);
        self.states.lock().unwrap().insert(project, false);
        Ok(())
    }
}

#[tokio::test]
async fn all_pages_and_inspections_complete_before_controller_is_returned() {
    let rows = vec![
        intent(1, Desired::Enabled, true),
        intent(2, Desired::ManualStopped, true),
        intent(3, Desired::Enabled, false),
    ];
    let source = Source::new(rows.iter().map(|row| Ok(vec![*row])).collect(), false);
    let ops = Operations::new(&rows, false, false, None);
    let plan = RecoveryPlan::new(
        targets(&rows),
        RecoveryConfig {
            page_size: 1,
            ..RecoveryConfig::default()
        },
    )
    .unwrap();
    let (_directory, writer) = lock();
    let controller = plan
        .recover(ops.clone(), scheduler(), writer, Guard, source.clone())
        .await
        .unwrap();
    assert_eq!(controller.summary().projects, 3);
    assert_eq!(controller.summary().suspended, 1);
    let controller = controller.activate_after_quiescence();
    assert_eq!(
        *source.calls.lock().unwrap(),
        vec![
            (Uuid::nil(), 1),
            (rows[0].project, 1),
            (rows[1].project, 1),
            (rows[2].project, 1)
        ]
    );
    assert_eq!(ops.inspections.load(Ordering::SeqCst), 3);
    ops.assert_read_only();
    assert_eq!(
        controller
            .start(owner(), rows[1].project, Duration::from_secs(1))
            .await,
        Err(ControlError::Disabled)
    );
    assert_eq!(
        controller
            .start(owner(), rows[2].project, Duration::from_secs(1))
            .await,
        Err(ControlError::Disabled)
    );
    assert!(matches!(
        controller
            .acquire(owner(), rows[2].project, LeaseKind::Sftp)
            .await,
        Err(ControlError::Disabled)
    ));
    controller
        .start(owner(), rows[0].project, Duration::from_secs(1))
        .await
        .unwrap();
    assert!(controller
        .acquire(owner(), rows[0].project, LeaseKind::Http)
        .await
        .is_ok());
}

#[tokio::test]
async fn running_blocked_or_manual_projects_are_suspended_without_start_or_stop() {
    let rows = vec![
        intent(1, Desired::Enabled, false),
        intent(2, Desired::ManualStopped, true),
    ];
    let ops = Operations::new(&rows, true, false, None);
    let (_directory, writer) = lock();
    let controller = RecoveryPlan::new(targets(&rows), RecoveryConfig::default())
        .unwrap()
        .recover(
            ops.clone(),
            scheduler(),
            writer,
            Guard,
            Source::new(vec![Ok(rows.clone())], false),
        )
        .await
        .unwrap();
    assert_eq!(controller.summary().running, 2);
    assert_eq!(controller.summary().manual_stop_pending, 2);
    let controller = controller.activate_after_quiescence();
    for row in rows {
        assert_eq!(
            controller.reconcile(owner(), row.project).await.unwrap(),
            Next::StopRequired
        );
        assert_eq!(
            controller
                .start(owner(), row.project, Duration::from_secs(1))
                .await,
            Err(ControlError::Disabled)
        );
        assert!(matches!(
            controller
                .acquire(owner(), row.project, LeaseKind::Terminal)
                .await,
            Err(ControlError::Disabled)
        ));
    }
    ops.assert_read_only();
}

#[tokio::test]
async fn malformed_incomplete_and_failed_pages_never_reach_docker() {
    let first = intent(1, Desired::Enabled, true);
    let second = intent(2, Desired::Enabled, true);
    let mut foreign = first;
    foreign.owner = Uuid::from_u128(101);
    let mut nil_owner = first;
    nil_owner.owner = Uuid::nil();
    let mut nil_epoch = first;
    nil_epoch.version.epoch = Uuid::nil();
    let mut negative = first;
    negative.version.revision = -1;
    for (pages, expected) in [
        (vec![Ok(vec![])], RecoveryError::Incomplete),
        (
            vec![Err(StoreError::Database)],
            RecoveryError::Source(StoreError::Database),
        ),
        (
            vec![Err(StoreError::LegacyDrift)],
            RecoveryError::Source(StoreError::LegacyDrift),
        ),
        (vec![Ok(vec![foreign])], RecoveryError::IdentityMismatch),
        (
            vec![Ok(vec![intent(0, Desired::Enabled, true)])],
            RecoveryError::InvalidPage,
        ),
        (vec![Ok(vec![nil_owner])], RecoveryError::InvalidPage),
        (vec![Ok(vec![nil_epoch])], RecoveryError::InvalidPage),
        (vec![Ok(vec![negative])], RecoveryError::InvalidPage),
        (vec![Ok(vec![second, first])], RecoveryError::InvalidPage),
        (
            vec![Ok(vec![first]), Ok(vec![first])],
            RecoveryError::InvalidPage,
        ),
        (
            vec![Ok(vec![intent(3, Desired::Enabled, true)])],
            RecoveryError::IdentityMismatch,
        ),
    ] {
        let rows = [first, second];
        let ops = Operations::new(&rows, true, false, None);
        let (directory, writer) = lock();
        let result = RecoveryPlan::new(targets(&rows), RecoveryConfig::default())
            .unwrap()
            .recover(
                ops.clone(),
                scheduler(),
                writer,
                Guard,
                Source::new(pages, false),
            )
            .await;
        assert!(matches!(result,Err(error) if error==expected));
        assert_eq!(ops.inspections.load(Ordering::SeqCst), 0);
        ops.assert_read_only();
        assert!(WriterLock::acquire(&File::open(directory.path()).unwrap()).is_ok());
    }
}

#[tokio::test]
async fn oversized_page_and_failed_inspection_cannot_return_partial_controller() {
    let rows = [
        intent(1, Desired::Enabled, true),
        intent(2, Desired::Enabled, true),
    ];
    let ops = Operations::new(&rows, true, false, None);
    let (_directory, writer) = lock();
    let result = RecoveryPlan::new(
        targets(&rows),
        RecoveryConfig {
            page_size: 1,
            ..RecoveryConfig::default()
        },
    )
    .unwrap()
    .recover(
        ops.clone(),
        scheduler(),
        writer,
        Guard,
        Source::new(vec![Ok(rows.to_vec())], false),
    )
    .await;
    assert!(matches!(result, Err(RecoveryError::InvalidPage)));
    assert_eq!(ops.inspections.load(Ordering::SeqCst), 0);
    for error in [
        ControlError::DockerUnavailable,
        ControlError::NotFound,
        ControlError::InvalidState,
    ] {
        let ops = Operations::new(&rows, true, false, Some(error));
        let (directory, writer) = lock();
        let result = RecoveryPlan::new(targets(&rows), RecoveryConfig::default())
            .unwrap()
            .recover(
                ops.clone(),
                scheduler(),
                writer,
                Guard,
                Source::new(vec![Ok(rows.to_vec())], false),
            )
            .await;
        assert!(matches!(result,Err(RecoveryError::Control(actual)) if actual==error));
        ops.assert_read_only();
        assert!(WriterLock::acquire(&File::open(directory.path()).unwrap()).is_ok());
    }
}

#[tokio::test(start_paused = true)]
async fn query_inspect_and_overall_deadlines_fail_closed_and_release_writer() {
    let rows = [intent(1, Desired::Enabled, true)];
    for kind in ["query", "inspect", "overall"] {
        let ops = Operations::new(&rows, true, kind == "inspect", None);
        let source = Source::new(vec![Ok(rows.to_vec())], kind != "inspect");
        let (directory, writer) = lock();
        let config = RecoveryConfig {
            query_timeout: Duration::from_secs(2),
            inspect_timeout: Duration::from_secs(2),
            overall_timeout: if kind == "overall" {
                Duration::from_secs(1)
            } else {
                Duration::from_secs(10)
            },
            ..RecoveryConfig::default()
        };
        let result = RecoveryPlan::new(targets(&rows), config)
            .unwrap()
            .recover(ops.clone(), scheduler(), writer, Guard, source)
            .await;
        let expected = match kind {
            "query" => RecoveryError::QueryTimeout,
            "inspect" => RecoveryError::InspectTimeout,
            _ => RecoveryError::OverallTimeout,
        };
        assert!(matches!(result,Err(error) if error==expected));
        ops.assert_read_only();
        assert!(WriterLock::acquire(&File::open(directory.path()).unwrap()).is_ok());
    }
}

#[tokio::test]
async fn recovery_holds_writer_while_loading_and_cancellation_releases_it() {
    let rows = [intent(1, Desired::Enabled, true)];
    let source = Source::new(vec![Ok(rows.to_vec())], true);
    let ops = Operations::new(&rows, true, false, None);
    let (directory, writer) = lock();
    let plan = RecoveryPlan::new(targets(&rows), RecoveryConfig::default()).unwrap();
    let task = tokio::spawn(plan.recover(ops.clone(), scheduler(), writer, Guard, source.clone()));
    source.entered.notified().await;
    let parent = File::open(directory.path()).unwrap();
    assert!(WriterLock::acquire(&parent).is_err());
    task.abort();
    match task.await {
        Err(error) => assert!(error.is_cancelled()),
        Ok(_) => panic!("recovery should have been cancelled"),
    }
    assert!(WriterLock::acquire(&parent).is_ok());
    ops.assert_read_only();
    assert_eq!(ops.inspections.load(Ordering::SeqCst), 0);
}

#[test]
fn configuration_and_inventory_bounds_are_required() {
    let row = intent(1, Desired::Enabled, true);
    for config in [
        RecoveryConfig {
            page_size: 0,
            ..RecoveryConfig::default()
        },
        RecoveryConfig {
            page_size: 501,
            ..RecoveryConfig::default()
        },
        RecoveryConfig {
            query_timeout: Duration::ZERO,
            ..RecoveryConfig::default()
        },
        RecoveryConfig {
            query_timeout: Duration::from_secs(31),
            ..RecoveryConfig::default()
        },
        RecoveryConfig {
            inspect_timeout: Duration::ZERO,
            ..RecoveryConfig::default()
        },
        RecoveryConfig {
            inspect_timeout: Duration::from_secs(31),
            ..RecoveryConfig::default()
        },
        RecoveryConfig {
            overall_timeout: Duration::ZERO,
            ..RecoveryConfig::default()
        },
        RecoveryConfig {
            overall_timeout: Duration::from_secs(301),
            ..RecoveryConfig::default()
        },
    ] {
        assert!(matches!(
            RecoveryPlan::new(targets(&[row]), config),
            Err(RecoveryError::InvalidConfig)
        ));
    }
    for inventory in [
        targets(&[row, row]),
        vec![RecoveryTarget {
            project: Uuid::nil(),
            owner: owner(),
        }],
        vec![RecoveryTarget {
            project: row.project,
            owner: Uuid::nil(),
        }],
        targets(&vec![row; 10001]),
    ] {
        assert!(matches!(
            RecoveryPlan::new(inventory, RecoveryConfig::default()),
            Err(RecoveryError::InvalidInventory)
        ));
    }
}

#[tokio::test]
async fn ready_registry_stays_gated_and_holds_writer_until_explicit_activation() {
    let rows = [intent(1, Desired::Enabled, true)];
    let ops = Operations::new(&rows, true, false, None);
    let (directory, writer) = lock();
    let pending = RecoveryPlan::new(targets(&rows), RecoveryConfig::default())
        .unwrap()
        .recover(
            ops.clone(),
            scheduler(),
            writer,
            Guard,
            Source::new(vec![Ok(rows.to_vec())], false),
        )
        .await
        .unwrap();
    assert_eq!(pending.summary().running, 1);
    let parent = File::open(directory.path()).unwrap();
    assert!(WriterLock::acquire(&parent).is_err());
    ops.assert_read_only();
    let controller = pending.activate_after_quiescence();
    assert!(WriterLock::acquire(&parent).is_err());
    assert!(controller
        .acquire(owner(), rows[0].project, LeaseKind::Http)
        .await
        .is_ok());
    drop(controller);
    assert!(WriterLock::acquire(&parent).is_ok());
}

#[tokio::test]
async fn failure_after_partial_reconciliation_drops_unexposed_registry() {
    let rows = [
        intent(1, Desired::Enabled, true),
        intent(2, Desired::Enabled, true),
    ];
    let ops = Operations::new(&rows, true, false, Some(ControlError::DockerUnavailable));
    ops.error_after.store(1, Ordering::SeqCst);
    let (directory, writer) = lock();
    let result = RecoveryPlan::new(targets(&rows), RecoveryConfig::default())
        .unwrap()
        .recover(
            ops.clone(),
            scheduler(),
            writer,
            Guard,
            Source::new(vec![Ok(rows.to_vec())], false),
        )
        .await;
    assert!(matches!(
        result,
        Err(RecoveryError::Control(ControlError::DockerUnavailable))
    ));
    assert_eq!(ops.inspections.load(Ordering::SeqCst), 2);
    ops.assert_read_only();
    assert!(WriterLock::acquire(&File::open(directory.path()).unwrap()).is_ok());
}

#[tokio::test]
async fn cancellation_during_read_only_inspection_releases_gated_registry() {
    let rows = [intent(1, Desired::Enabled, true)];
    let ops = Operations::new(&rows, true, true, None);
    let (directory, writer) = lock();
    let plan = RecoveryPlan::new(targets(&rows), RecoveryConfig::default()).unwrap();
    let task = tokio::spawn(plan.recover(
        ops.clone(),
        scheduler(),
        writer,
        Guard,
        Source::new(vec![Ok(rows.to_vec())], false),
    ));
    ops.entered.notified().await;
    let parent = File::open(directory.path()).unwrap();
    assert!(WriterLock::acquire(&parent).is_err());
    task.abort();
    match task.await {
        Err(error) => assert!(error.is_cancelled()),
        Ok(_) => panic!("recovery should have been cancelled"),
    }
    assert!(WriterLock::acquire(&parent).is_ok());
    ops.assert_read_only();
}

#[tokio::test]
async fn empty_inventory_still_checks_for_unexpected_persistent_projects() {
    for unexpected in [false, true] {
        let source = Source::new(
            if unexpected {
                vec![Ok(vec![intent(1, Desired::Enabled, true)])]
            } else {
                vec![]
            },
            false,
        );
        let ops = Operations::new(&[], false, false, None);
        let (_directory, writer) = lock();
        let result = RecoveryPlan::new(vec![], RecoveryConfig::default())
            .unwrap()
            .recover(ops.clone(), scheduler(), writer, Guard, source.clone())
            .await;
        if unexpected {
            assert!(matches!(result, Err(RecoveryError::IdentityMismatch)));
        } else {
            assert_eq!(result.unwrap().summary().projects, 0);
        }
        assert_eq!(source.calls.lock().unwrap().len(), 1);
        assert_eq!(ops.inspections.load(Ordering::SeqCst), 0);
        ops.assert_read_only();
    }
}

#[tokio::test]
async fn late_change_prevents_activation_even_after_successful_inspection() {
    let rows = [intent(1, Desired::Enabled, true)];
    for change in [
        "owner", "revision", "eligible", "desired", "removed", "added",
    ] {
        let ops = Operations::new(&rows, true, false, None);
        let source = Source::new(vec![Ok(rows.to_vec())], false);
        {
            let mut snapshot = source.snapshot.lock().unwrap();
            match change {
                "owner" => snapshot[0].owner = Uuid::from_u128(123),
                "revision" => snapshot[0].version.revision += 1,
                "eligible" => snapshot[0].eligible = false,
                "desired" => snapshot[0].desired = Desired::ManualStopped,
                "removed" => snapshot.clear(),
                "added" => snapshot.push(intent(2, Desired::Enabled, true)),
                _ => unreachable!(),
            }
        }
        let (_dir, writer) = lock();
        let result = RecoveryPlan::new(targets(&rows), RecoveryConfig::default())
            .unwrap()
            .recover(ops.clone(), scheduler(), writer, Guard, source)
            .await;
        assert!(
            matches!(result, Err(RecoveryError::Source(StoreError::StaleVersion))),
            "{change}"
        );
        assert_eq!(ops.inspections.load(Ordering::SeqCst), 1);
        ops.assert_read_only();
    }
}
