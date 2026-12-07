//! Durable command composition using controlled sources, never production.
use std::{
    collections::HashMap,
    fs::File,
    os::unix::fs::PermissionsExt,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::sync::{Notify, Semaphore};
use uuid::Uuid;
use zawertun_project_lifecycle::{Desired as LocalDesired, LeaseKind};
use zawertun_runtime_inspector::{
    commands::{Application, CommandConfig, CommandError, DesiredStore, DurableCommands},
    control::{ContainerOperations, ControlError, RuntimeControl},
    intent::StartGuard,
    writer_lock::WriterLock,
    ProjectState,
};
use zawertun_runtime_store::{Desired, Error as StoreError, Intent, Version};
use zawertun_scheduler::Scheduler;
fn id(n: u128) -> Uuid {
    Uuid::from_u128(n)
}
fn version(revision: i64) -> Version {
    Version {
        epoch: id(100),
        revision,
    }
}
fn intent(project: Uuid) -> Intent {
    Intent {
        project,
        owner: id(90),
        desired: Desired::Enabled,
        version: version(0),
        eligible: true,
    }
}
struct Database {
    rows: Mutex<HashMap<Uuid, Intent>>,
    calls: AtomicUsize,
    block: AtomicBool,
    entered: Notify,
    release: Semaphore,
    error: Mutex<Option<StoreError>>,
    wrong: AtomicBool,
    panic: AtomicBool,
}
#[derive(Clone)]
struct Source(Arc<Database>);
impl DesiredStore for Source {
    async fn compare_set(
        &self,
        project: Uuid,
        owner: Uuid,
        _actor: Uuid,
        expected: Version,
        target: Desired,
    ) -> Result<Intent, StoreError> {
        self.0.calls.fetch_add(1, Ordering::SeqCst);
        self.0.entered.notify_one();
        if self.0.block.load(Ordering::SeqCst) {
            self.0.release.acquire().await.unwrap().forget();
        }
        assert!(
            !self.0.panic.load(Ordering::SeqCst),
            "controlled persistence panic"
        );
        if let Some(error) = *self.0.error.lock().unwrap() {
            return Err(error);
        }
        let mut rows = self.0.rows.lock().unwrap();
        let row = rows
            .get_mut(&project)
            .filter(|r| r.owner == owner)
            .ok_or(StoreError::NotFound)?;
        if row.version != expected {
            return Err(StoreError::StaleVersion);
        }
        if target == Desired::Enabled && !row.eligible {
            return Err(StoreError::AccountBlocked);
        }
        if row.desired != target {
            row.desired = target;
            row.version.revision += 1;
        }
        let mut result = *row;
        if self.0.wrong.load(Ordering::SeqCst) {
            result.owner = id(999);
        }
        Ok(result)
    }
}
impl StartGuard for Source {
    async fn authorize_start(&self, project: Uuid, owner: Uuid) -> Result<(), ControlError> {
        let rows = self.0.rows.lock().unwrap();
        let row = rows
            .get(&project)
            .filter(|r| r.owner == owner)
            .ok_or(ControlError::NotFound)?;
        if row.desired == Desired::Enabled && row.eligible {
            Ok(())
        } else {
            Err(ControlError::Disabled)
        }
    }
}
struct OperationsState {
    running: Mutex<HashMap<Uuid, bool>>,
    starts: AtomicUsize,
    stops: AtomicUsize,
    block: AtomicBool,
    entered: Notify,
    release: Semaphore,
    fail: AtomicBool,
    block_start: AtomicBool,
    start_entered: Notify,
    start_release: Semaphore,
}
#[derive(Clone)]
struct Operations(Arc<OperationsState>);
impl ContainerOperations for Operations {
    async fn inspect(&self, project: Uuid, owner: Uuid) -> Result<ProjectState, ControlError> {
        if owner != id(90) {
            return Err(ControlError::NotFound);
        }
        let running = *self
            .0
            .running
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
        self.0.starts.fetch_add(1, Ordering::SeqCst);
        self.0.start_entered.notify_one();
        if self.0.block_start.load(Ordering::SeqCst) {
            self.0.start_release.acquire().await.unwrap().forget();
        }
        self.0.running.lock().unwrap().insert(project, true);
        Ok(())
    }
    async fn stop(&self, project: Uuid) -> Result<(), ControlError> {
        self.0.stops.fetch_add(1, Ordering::SeqCst);
        self.0.entered.notify_one();
        if self.0.block.load(Ordering::SeqCst) {
            self.0.release.acquire().await.unwrap().forget();
        }
        if self.0.fail.load(Ordering::SeqCst) {
            return Err(ControlError::DockerUnavailable);
        }
        self.0.running.lock().unwrap().insert(project, false);
        Ok(())
    }
}
type Commands = DurableCommands<Operations, Source, Source>;
struct Lab {
    _directory: tempfile::TempDir,
    source: Source,
    operations: Operations,
    commands: Commands,
    scheduler: Scheduler,
}
async fn lab(config: CommandConfig) -> Lab {
    lab_with_running(config, true).await
}
async fn lab_with_running(config: CommandConfig, running: bool) -> Lab {
    let source = Source(Arc::new(Database {
        rows: Mutex::new([(id(1), intent(id(1))), (id(2), intent(id(2)))].into()),
        calls: AtomicUsize::new(0),
        block: AtomicBool::new(false),
        entered: Notify::new(),
        release: Semaphore::new(0),
        error: Mutex::new(None),
        wrong: AtomicBool::new(false),
        panic: AtomicBool::new(false),
    }));
    let operations = Operations(Arc::new(OperationsState {
        running: Mutex::new([(id(1), running), (id(2), running)].into()),
        starts: AtomicUsize::new(0),
        stops: AtomicUsize::new(0),
        block: AtomicBool::new(false),
        entered: Notify::new(),
        release: Semaphore::new(0),
        fail: AtomicBool::new(false),
        block_start: AtomicBool::new(false),
        start_entered: Notify::new(),
        start_release: Semaphore::new(0),
    }));
    let directory = tempfile::tempdir().unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let scheduler = Scheduler::new(1, 8, Duration::from_secs(2)).unwrap();
    let controller = RuntimeControl::new(
        operations.clone(),
        scheduler.clone(),
        WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap(),
        source.clone(),
    );
    for project in [id(1), id(2)] {
        controller
            .register(id(90), project, LocalDesired::Enabled)
            .await
            .unwrap();
        controller.reconcile(id(90), project).await.unwrap();
    }
    let commands = DurableCommands::new(controller, source.clone(), config)
        .await
        .unwrap();
    Lab {
        _directory: directory,
        source,
        operations,
        commands,
        scheduler,
    }
}
async fn command(
    commands: &Commands,
    project: Uuid,
    revision: i64,
    target: Desired,
) -> Result<zawertun_runtime_inspector::commands::CommandResult, CommandError> {
    commands
        .set_desired(
            id(90),
            id(90),
            project,
            version(revision),
            target,
            Duration::from_secs(2),
        )
        .await
}
async fn until_clean(commands: &Commands, project: Uuid) {
    // A running project's HTTP lease is available only after command guards clear.
    tokio::time::timeout(Duration::from_secs(2), async {
        while let Err(CommandError::Busy) = commands.acquire(id(90), project, LeaseKind::Http).await
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
}
#[tokio::test]
async fn durable_cas_precedes_local_stop_and_stale_enable_does_not_override_it() {
    let lab = lab(CommandConfig::default()).await;
    let result = command(&lab.commands, id(1), 0, Desired::ManualStopped)
        .await
        .unwrap();
    assert_eq!(result.application, Application::Stopped);
    assert_eq!(result.intent.version, version(1));
    assert_eq!(
        lab.commands
            .wake(id(90), id(1), Duration::from_secs(2))
            .await,
        Err(CommandError::Local(ControlError::Disabled))
    );
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::Enabled).await,
        Err(CommandError::Persistence(StoreError::StaleVersion))
    );
    assert_eq!(
        command(&lab.commands, id(1), 1, Desired::Enabled)
            .await
            .unwrap()
            .application,
        Application::Enabled
    );
    assert_eq!(
        lab.operations.0.starts.load(Ordering::SeqCst),
        0,
        "enable must not start Docker"
    );
    lab.commands
        .wake(id(90), id(1), Duration::from_secs(2))
        .await
        .unwrap();
    assert_eq!(lab.operations.0.starts.load(Ordering::SeqCst), 1);
}
#[tokio::test]
async fn active_session_installs_durable_stop_but_does_not_kill_activity() {
    let lab = lab(CommandConfig::default()).await;
    let lease = lab
        .commands
        .acquire(id(90), id(1), LeaseKind::Sftp)
        .await
        .unwrap();
    let result = command(&lab.commands, id(1), 0, Desired::ManualStopped)
        .await
        .unwrap();
    assert_eq!(result.application, Application::Draining);
    assert_eq!(lab.operations.0.stops.load(Ordering::SeqCst), 0);
    assert_eq!(
        lab.source.0.rows.lock().unwrap()[&id(1)].desired,
        Desired::ManualStopped
    );
    assert!(matches!(
        lab.commands.acquire(id(90), id(1), LeaseKind::Http).await,
        Err(CommandError::Local(ControlError::Disabled))
    ));
    drop(lease);
    command(&lab.commands, id(1), 1, Desired::Enabled)
        .await
        .unwrap();
}
#[tokio::test]
async fn disconnected_caller_retains_project_and_global_slots_until_stop_finishes() {
    let lab = lab(CommandConfig {
        max_in_flight: 1,
        ..CommandConfig::default()
    })
    .await;
    lab.operations.0.block.store(true, Ordering::SeqCst);
    let task = tokio::spawn({
        let commands = lab.commands.clone();
        async move { command(&commands, id(1), 0, Desired::ManualStopped).await }
    });
    tokio::time::timeout(Duration::from_secs(2), lab.operations.0.entered.notified())
        .await
        .unwrap();
    task.abort();
    let _ = task.await;
    assert_eq!(
        lab.source.0.rows.lock().unwrap()[&id(1)].desired,
        Desired::ManualStopped
    );
    assert_eq!(
        command(&lab.commands, id(1), 1, Desired::Enabled).await,
        Err(CommandError::Busy)
    );
    assert_eq!(
        command(&lab.commands, id(2), 0, Desired::ManualStopped).await,
        Err(CommandError::Busy)
    );
    lab.operations.0.release.add_permits(1);
    until_clean(&lab.commands, id(1)).await;
    command(&lab.commands, id(1), 1, Desired::Enabled)
        .await
        .unwrap();
    assert_eq!(lab.source.0.calls.load(Ordering::SeqCst), 2);
}
#[tokio::test]
async fn caller_deadline_does_not_cancel_accepted_persistence() {
    let lab = lab(CommandConfig::default()).await;
    lab.source.0.block.store(true, Ordering::SeqCst);
    assert_eq!(
        lab.commands
            .set_desired(
                id(90),
                id(90),
                id(1),
                version(0),
                Desired::ManualStopped,
                Duration::from_millis(10)
            )
            .await,
        Err(CommandError::WaitTimeout)
    );
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::Enabled).await,
        Err(CommandError::Busy)
    );
    lab.source.0.release.add_permits(1);
    until_clean(&lab.commands, id(1)).await;
    assert_eq!(
        lab.source.0.rows.lock().unwrap()[&id(1)].desired,
        Desired::ManualStopped
    );
    assert_eq!(lab.operations.0.stops.load(Ordering::SeqCst), 1);
}
#[tokio::test]
async fn uncertain_database_timeout_closes_only_affected_project() {
    let lab = lab(CommandConfig {
        persistence_timeout: Duration::from_millis(10),
        ..CommandConfig::default()
    })
    .await;
    lab.source.0.block.store(true, Ordering::SeqCst);
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::ManualStopped).await,
        Err(CommandError::PersistenceTimeout)
    );
    assert_eq!(
        lab.commands
            .wake(id(90), id(1), Duration::from_secs(2))
            .await,
        Err(CommandError::NeedsRecovery)
    );
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::Enabled).await,
        Err(CommandError::NeedsRecovery)
    );
    assert!(lab
        .commands
        .acquire(id(90), id(2), LeaseKind::Http)
        .await
        .is_ok());
    assert_eq!(lab.operations.0.stops.load(Ordering::SeqCst), 0);
}
#[tokio::test]
async fn database_transport_error_wrong_identity_and_panic_never_reopen_admissions() {
    for case in 0..5 {
        let lab = lab(CommandConfig::default()).await;
        match case {
            0 => *lab.source.0.error.lock().unwrap() = Some(StoreError::Database),
            1 => lab.source.0.wrong.store(true, Ordering::SeqCst),
            2 => lab.source.0.panic.store(true, Ordering::SeqCst),
            3 => *lab.source.0.error.lock().unwrap() = Some(StoreError::LegacyDrift),
            _ => *lab.source.0.error.lock().unwrap() = Some(StoreError::NotFound),
        }
        let result = command(&lab.commands, id(1), 0, Desired::ManualStopped).await;
        let expected = match case {
            0 => CommandError::Persistence(StoreError::Database),
            1 => CommandError::NeedsRecovery,
            2 => CommandError::WorkerFailed,
            3 => CommandError::Persistence(StoreError::LegacyDrift),
            _ => CommandError::Persistence(StoreError::NotFound),
        };
        assert_eq!(result, Err(expected));
        assert_eq!(
            lab.commands
                .wake(id(90), id(1), Duration::from_secs(2))
                .await,
            Err(CommandError::NeedsRecovery)
        );
        assert_eq!(lab.operations.0.stops.load(Ordering::SeqCst), 0);
    }
}
#[tokio::test]
async fn failed_runtime_application_preserves_committed_stop_and_requires_recovery() {
    let lab = lab(CommandConfig::default()).await;
    lab.operations.0.fail.store(true, Ordering::SeqCst);
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::ManualStopped).await,
        Err(CommandError::Local(ControlError::DockerUnavailable))
    );
    assert_eq!(
        lab.source.0.rows.lock().unwrap()[&id(1)].desired,
        Desired::ManualStopped
    );
    assert_eq!(
        command(&lab.commands, id(1), 1, Desired::Enabled).await,
        Err(CommandError::NeedsRecovery)
    );
}
#[tokio::test]
async fn foreign_owner_invalid_identity_and_rejected_cas_never_mutate_runtime() {
    let lab = lab(CommandConfig::default()).await;
    assert_eq!(
        lab.commands
            .set_desired(
                id(91),
                id(91),
                id(1),
                version(0),
                Desired::ManualStopped,
                Duration::from_secs(2)
            )
            .await,
        Err(CommandError::NotFound)
    );
    assert_eq!(
        lab.commands
            .set_desired(
                id(90),
                Uuid::nil(),
                id(1),
                version(0),
                Desired::ManualStopped,
                Duration::from_secs(2)
            )
            .await,
        Err(CommandError::InvalidIdentity)
    );
    assert_eq!(lab.source.0.calls.load(Ordering::SeqCst), 0);
    *lab.source.0.error.lock().unwrap() = Some(StoreError::AccountBlocked);
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::Enabled).await,
        Err(CommandError::Persistence(StoreError::AccountBlocked))
    );
    *lab.source.0.error.lock().unwrap() = None;
    assert!(command(&lab.commands, id(1), 0, Desired::ManualStopped)
        .await
        .is_ok());
}

#[tokio::test]
async fn unreconciled_controller_cannot_be_used_to_write_durable_intent() {
    let lab = lab(CommandConfig::default()).await;
    let directory = tempfile::tempdir().unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let controller = RuntimeControl::new(
        lab.operations.clone(),
        Scheduler::new(1, 8, Duration::from_secs(2)).unwrap(),
        WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap(),
        lab.source.clone(),
    );
    controller
        .register(id(90), id(1), LocalDesired::Enabled)
        .await
        .unwrap();
    assert!(matches!(
        DurableCommands::new(controller, lab.source.clone(), CommandConfig::default()).await,
        Err(CommandError::Local(ControlError::NeedsReconcile))
    ));
    assert_eq!(lab.source.0.calls.load(Ordering::SeqCst), 0);
    WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap();
}

#[tokio::test]
async fn accepted_desired_command_fences_previously_queued_wake_before_database_returns() {
    let lab = lab_with_running(CommandConfig::default(), false).await;
    lab.operations.0.block_start.store(true, Ordering::SeqCst);
    let first = tokio::spawn({
        let commands = lab.commands.clone();
        async move { commands.wake(id(90), id(2), Duration::from_secs(2)).await }
    });
    tokio::time::timeout(
        Duration::from_secs(2),
        lab.operations.0.start_entered.notified(),
    )
    .await
    .unwrap();
    let queued = tokio::spawn({
        let commands = lab.commands.clone();
        async move { commands.wake(id(90), id(1), Duration::from_secs(2)).await }
    });
    tokio::time::timeout(Duration::from_secs(2), async {
        while lab.scheduler.pending().await != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    lab.source.0.block.store(true, Ordering::SeqCst);
    let stop = tokio::spawn({
        let commands = lab.commands.clone();
        async move { command(&commands, id(1), 0, Desired::ManualStopped).await }
    });
    tokio::time::timeout(Duration::from_secs(2), lab.source.0.entered.notified())
        .await
        .unwrap();
    lab.operations.0.block_start.store(false, Ordering::SeqCst);
    lab.operations.0.start_release.add_permits(1);
    first.await.unwrap().unwrap();
    assert_eq!(
        queued.await.unwrap(),
        Err(CommandError::Local(ControlError::OperationFailed))
    );
    assert_eq!(
        lab.operations.0.starts.load(Ordering::SeqCst),
        1,
        "old queued wake must not invoke Docker during a pending durable command"
    );
    lab.source.0.release.add_permits(1);
    assert_eq!(
        stop.await.unwrap().unwrap().application,
        Application::Stopped
    );
}

#[tokio::test]
async fn attached_supervisor_drains_sftp_manual_stop_without_raw_controller_access() {
    use zawertun_runtime_inspector::supervisor::SupervisorConfig;
    let lab = lab(CommandConfig::default()).await;
    let mut supervisor = lab
        .commands
        .idle_supervisor(SupervisorConfig::default())
        .unwrap();
    let lease = lab
        .commands
        .acquire(id(90), id(1), LeaseKind::Sftp)
        .await
        .unwrap();
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::ManualStopped)
            .await
            .unwrap()
            .application,
        Application::Draining
    );
    assert_eq!(supervisor.sweep().await.stopped, 0);
    drop(lease);
    let report = supervisor.sweep().await;
    assert_eq!((report.stopped, report.manual_stopped), (1, 1));
    assert_eq!(
        lab.commands
            .wake(id(90), id(1), Duration::from_secs(2))
            .await,
        Err(CommandError::Local(ControlError::Disabled))
    );
    command(&lab.commands, id(1), 1, Desired::Enabled)
        .await
        .unwrap();
    lab.commands
        .wake(id(90), id(1), Duration::from_secs(2))
        .await
        .unwrap();
}
#[tokio::test]
async fn attached_supervisor_does_not_drain_during_uncertain_enable_commit() {
    use zawertun_runtime_inspector::supervisor::SupervisorConfig;
    let lab = lab(CommandConfig {
        persistence_timeout: Duration::from_millis(10),
        ..CommandConfig::default()
    })
    .await;
    let mut supervisor = lab
        .commands
        .idle_supervisor(SupervisorConfig::default())
        .unwrap();
    let lease = lab
        .commands
        .acquire(id(90), id(1), LeaseKind::Sftp)
        .await
        .unwrap();
    assert_eq!(
        command(&lab.commands, id(1), 0, Desired::ManualStopped)
            .await
            .unwrap()
            .application,
        Application::Draining
    );
    drop(lease);
    lab.source.0.block.store(true, Ordering::SeqCst);
    assert_eq!(
        command(&lab.commands, id(1), 1, Desired::Enabled).await,
        Err(CommandError::PersistenceTimeout)
    );
    let report = supervisor.sweep().await;
    assert_eq!((report.deferred, report.stopped, report.failed), (1, 0, 0));
    assert_eq!(lab.operations.0.stops.load(Ordering::SeqCst), 0);
}
#[tokio::test]
async fn only_one_supervisor_can_be_attached_across_coordinator_clones() {
    use zawertun_runtime_inspector::supervisor::{SupervisorConfig, SupervisorError};
    let lab = lab(CommandConfig::default()).await;
    let clone = lab.commands.clone();
    assert!(matches!(
        lab.commands.idle_supervisor(SupervisorConfig {
            batch_size: 0,
            ..SupervisorConfig::default()
        }),
        Err(SupervisorError::InvalidConfig)
    ));
    let supervisor = lab
        .commands
        .idle_supervisor(SupervisorConfig::default())
        .unwrap();
    assert!(matches!(
        clone.idle_supervisor(SupervisorConfig::default()),
        Err(SupervisorError::AlreadyAttached)
    ));
    drop(supervisor);
    assert!(matches!(
        clone.idle_supervisor(SupervisorConfig::default()),
        Err(SupervisorError::AlreadyAttached)
    ));
}
