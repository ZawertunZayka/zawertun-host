use super::*;
use crate::{writer_lock::WriterLock, ProjectState};
use std::{
    collections::HashMap,
    fs::File,
    os::unix::fs::PermissionsExt,
    sync::{Arc, Mutex},
    time::Instant,
};
use tokio::sync::{Notify, Semaphore};
use zawertun_project_lifecycle::{Desired, LeaseKind};
use zawertun_scheduler::Scheduler;

struct Fake {
    running: Mutex<HashMap<Uuid, bool>>,
    inspections: Mutex<Vec<Uuid>>,
    stops: Mutex<Vec<Uuid>>,
    blocked: Mutex<Option<Uuid>>,
    active_process: Mutex<Option<Uuid>>,
    entered: Notify,
    release: Semaphore,
}
impl Default for Fake {
    fn default() -> Self {
        Self {
            running: Mutex::new(HashMap::new()),
            inspections: Mutex::new(Vec::new()),
            stops: Mutex::new(Vec::new()),
            blocked: Mutex::new(None),
            active_process: Mutex::new(None),
            entered: Notify::new(),
            release: Semaphore::new(0),
        }
    }
}
#[derive(Clone)]
struct Operations(Arc<Fake>);
struct Guard;
impl StartGuard for Guard {
    async fn authorize_start(&self, _: Uuid, _: Uuid) -> Result<(), ControlError> {
        Ok(())
    }
}
impl ContainerOperations for Operations {
    async fn inspect(&self, project: Uuid, _: Uuid) -> Result<ProjectState, ControlError> {
        self.0.inspections.lock().unwrap().push(project);
        let running = *self.0.running.lock().unwrap().get(&project).unwrap();
        Ok(ProjectState {
            running,
            status: if running { "running" } else { "exited" }.into(),
            exit_code: 0,
        })
    }
    async fn start(&self, project: Uuid) -> Result<(), ControlError> {
        self.0.running.lock().unwrap().insert(project, true);
        Ok(())
    }
    async fn stop(&self, project: Uuid) -> Result<(), ControlError> {
        if *self.0.active_process.lock().unwrap() == Some(project) {
            return Err(ControlError::ActiveLeases);
        }
        self.0.stops.lock().unwrap().push(project);
        let blocked = *self.0.blocked.lock().unwrap() == Some(project);
        if blocked {
            self.0.entered.notify_one();
            self.0.release.acquire().await.unwrap().forget();
        }
        self.0.running.lock().unwrap().insert(project, false);
        Ok(())
    }
}

fn target(index: u128) -> IdleTarget {
    IdleTarget {
        owner: Uuid::from_u128(100 + index),
        project: Uuid::from_u128(1 + index),
    }
}
async fn fixture(
    count: usize,
) -> (
    RuntimeControl<Operations, Guard>,
    Arc<Fake>,
    tempfile::TempDir,
    Vec<IdleTarget>,
) {
    let directory = tempfile::tempdir().unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let writer = WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap();
    let fake = Arc::new(Fake::default());
    let controller = RuntimeControl::new(
        Operations(fake.clone()),
        Scheduler::new(1, 16, Duration::from_secs(5)).unwrap(),
        writer,
        Guard,
    );
    let targets: Vec<_> = (0..count).map(|index| target(index as u128)).collect();
    for target in &targets {
        fake.running.lock().unwrap().insert(target.project, true);
        controller
            .register(target.owner, target.project, Desired::Enabled)
            .await
            .unwrap();
        controller
            .reconcile(target.owner, target.project)
            .await
            .unwrap();
    }
    fake.inspections.lock().unwrap().clear();
    (controller, fake, directory, targets)
}

async fn settle() {
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test]
async fn bounded_round_robin_batches_visit_all_projects_without_rescanning_docker() {
    let (controller, fake, _directory, targets) = fixture(5).await;
    let mut supervisor = IdleSupervisor::new(
        controller,
        targets.clone(),
        SupervisorConfig {
            batch_size: 2,
            ..SupervisorConfig::default()
        },
    )
    .unwrap();
    let now = Instant::now() + Duration::from_secs(601);
    let first = supervisor.sweep_at(now).await;
    assert_eq!((first.examined, first.eligible, first.stopped), (2, 2, 2));
    let second = supervisor.sweep_at(now).await;
    assert_eq!(
        (second.examined, second.eligible, second.stopped),
        (2, 2, 2)
    );
    let third = supervisor.sweep_at(now).await;
    assert_eq!((third.examined, third.eligible, third.stopped), (2, 1, 1));
    assert_eq!(
        *fake.stops.lock().unwrap(),
        targets
            .iter()
            .map(|target| target.project)
            .collect::<Vec<_>>()
    );
    assert_eq!(fake.inspections.lock().unwrap().len(), 10);
}

#[tokio::test]
async fn manual_stopped_unknown_sleeping_recent_and_all_lease_kinds_are_filtered() {
    let (controller, fake, _directory, mut targets) = fixture(7).await;
    let unknown = target(7);
    controller
        .register(unknown.owner, unknown.project, Desired::Enabled)
        .await
        .unwrap();
    targets.push(unknown);
    controller
        .stop(targets[0].owner, targets[0].project)
        .await
        .unwrap();
    // Simulate an already-sleeping recovered project.
    fake.running
        .lock()
        .unwrap()
        .insert(targets[1].project, false);
    controller
        .reconcile(targets[1].owner, targets[1].project)
        .await
        .unwrap();
    let mut leases = Vec::new();
    for (target, kind) in targets[2..6].iter().zip([
        LeaseKind::Http,
        LeaseKind::Sftp,
        LeaseKind::Terminal,
        LeaseKind::Background,
    ]) {
        leases.push(
            controller
                .acquire(target.owner, target.project, kind)
                .await
                .unwrap(),
        );
    }
    fake.inspections.lock().unwrap().clear();
    fake.stops.lock().unwrap().clear();
    let mut supervisor =
        IdleSupervisor::new(controller, targets.clone(), SupervisorConfig::default()).unwrap();
    assert_eq!(supervisor.sweep().await.eligible, 0);
    assert!(fake.inspections.lock().unwrap().is_empty());
    let report = supervisor
        .sweep_at(Instant::now() + Duration::from_secs(601))
        .await;
    assert_eq!(
        (report.examined, report.eligible, report.stopped),
        (8, 1, 1)
    );
    assert_eq!(*fake.stops.lock().unwrap(), vec![targets[6].project]);
    drop(leases);
    assert_eq!(
        supervisor.sweep().await.eligible,
        0,
        "lease release restarts real idle interval"
    );
    let report = supervisor
        .sweep_at(Instant::now() + Duration::from_secs(601))
        .await;
    assert_eq!(report.stopped, 4);
}

#[tokio::test]
async fn advisory_candidate_does_not_reserve_or_bypass_lease_recheck() {
    let (controller, fake, _directory, targets) = fixture(1).await;
    let target = targets[0];
    let now = Instant::now() + Duration::from_secs(601);
    assert!(controller
        .stop_candidate_at(target.owner, target.project, Duration::from_secs(600), now)
        .await
        .unwrap()
        .is_some());
    let lease = controller
        .acquire(target.owner, target.project, LeaseKind::Sftp)
        .await
        .unwrap();
    assert_eq!(
        controller
            .idle_stop_at(target.owner, target.project, Duration::from_secs(600), now)
            .await,
        Err(ControlError::ActiveLeases)
    );
    assert!(fake.stops.lock().unwrap().is_empty());
    drop(lease);
}

#[tokio::test(start_paused = true)]
async fn slow_stop_timeout_preserves_admitted_work_and_allows_next_project() {
    let (controller, fake, _directory, targets) = fixture(2).await;
    *fake.blocked.lock().unwrap() = Some(targets[0].project);
    let mut supervisor = IdleSupervisor::new(
        controller,
        targets.clone(),
        SupervisorConfig {
            stop_wait_timeout: Duration::from_secs(1),
            ..SupervisorConfig::default()
        },
    )
    .unwrap();
    let now = Instant::now() + Duration::from_secs(601);
    let task = tokio::spawn(async move {
        let report = supervisor.sweep_at(now).await;
        (supervisor, report)
    });
    fake.entered.notified().await;
    tokio::time::advance(Duration::from_secs(1)).await;
    let (mut supervisor, report) = task.await.unwrap();
    assert_eq!(
        (report.eligible, report.stopped, report.timed_out),
        (2, 1, 1)
    );
    assert!(*fake
        .running
        .lock()
        .unwrap()
        .get(&targets[0].project)
        .unwrap());
    assert!(!*fake
        .running
        .lock()
        .unwrap()
        .get(&targets[1].project)
        .unwrap());
    assert_eq!(
        supervisor.sweep_at(now).await.eligible,
        0,
        "in-flight stop is not duplicated"
    );
    fake.release.add_permits(1);
    settle().await;
    assert!(!*fake
        .running
        .lock()
        .unwrap()
        .get(&targets[0].project)
        .unwrap());
}

#[tokio::test(start_paused = true)]
async fn periodic_run_waits_for_tick_and_shutdown_stops_scanning() {
    let (controller, fake, _directory, targets) = fixture(3).await;
    let supervisor = IdleSupervisor::new(
        controller,
        targets,
        SupervisorConfig {
            batch_size: 1,
            ..SupervisorConfig::default()
        },
    )
    .unwrap();
    let (shutdown, receive) = watch::channel(false);
    let now = Instant::now() + Duration::from_secs(601);
    let task = tokio::spawn(supervisor.run_with_clock(receive, move || now));
    settle().await;
    tokio::time::advance(Duration::from_secs(29)).await;
    settle().await;
    assert!(fake.stops.lock().unwrap().is_empty());
    tokio::time::advance(Duration::from_secs(1)).await;
    settle().await;
    assert_eq!(fake.stops.lock().unwrap().len(), 1);
    tokio::time::advance(Duration::from_secs(30)).await;
    settle().await;
    assert_eq!(fake.stops.lock().unwrap().len(), 2);
    shutdown.send(true).unwrap();
    task.await.unwrap();
    tokio::time::advance(Duration::from_secs(300)).await;
    settle().await;
    assert_eq!(fake.stops.lock().unwrap().len(), 2);
}

#[tokio::test(start_paused = true)]
async fn missed_ticks_do_not_create_catch_up_sweeps() {
    let (controller, fake, _directory, targets) = fixture(4).await;
    *fake.blocked.lock().unwrap() = Some(targets[0].project);
    let supervisor = IdleSupervisor::new(
        controller,
        targets,
        SupervisorConfig {
            batch_size: 1,
            ..SupervisorConfig::default()
        },
    )
    .unwrap();
    let (shutdown, receive) = watch::channel(false);
    let now = Instant::now() + Duration::from_secs(601);
    let task = tokio::spawn(supervisor.run_with_clock(receive, move || now));
    settle().await;
    tokio::time::advance(Duration::from_secs(30)).await;
    fake.entered.notified().await;
    tokio::time::advance(Duration::from_secs(95)).await;
    settle().await;
    assert_eq!(
        fake.stops.lock().unwrap().len(),
        2,
        "skip missed ticks instead of bursting through remaining projects"
    );
    fake.release.add_permits(1);
    shutdown.send(true).unwrap();
    task.await.unwrap();
    settle().await;
}

#[tokio::test(start_paused = true)]
async fn shutdown_cancels_waiter_but_admitted_stop_retains_writer_until_finished() {
    let (controller, fake, directory, targets) = fixture(1).await;
    *fake.blocked.lock().unwrap() = Some(targets[0].project);
    let supervisor =
        IdleSupervisor::new(controller.clone(), targets, SupervisorConfig::default()).unwrap();
    let (shutdown, receive) = watch::channel(false);
    let now = Instant::now() + Duration::from_secs(601);
    let task = tokio::spawn(supervisor.run_with_clock(receive, move || now));
    settle().await;
    tokio::time::advance(Duration::from_secs(30)).await;
    fake.entered.notified().await;
    shutdown.send(true).unwrap();
    task.await.unwrap();
    drop(controller);
    let parent = File::open(directory.path()).unwrap();
    assert!(WriterLock::acquire(&parent).is_err());
    fake.release.add_permits(1);
    settle().await;
    assert!(WriterLock::acquire(&parent).is_ok());
}

#[tokio::test]
async fn default_idle_threshold_is_ten_minutes() {
    let (controller, fake, _directory, targets) = fixture(1).await;
    let config = SupervisorConfig::default();
    assert_eq!(config.idle_timeout, Duration::from_secs(600));
    let mut supervisor = IdleSupervisor::new(controller, targets, config).unwrap();
    let now = Instant::now();
    assert_eq!(
        supervisor
            .sweep_at(now + Duration::from_secs(599))
            .await
            .eligible,
        0
    );
    assert!(fake.stops.lock().unwrap().is_empty());
    assert_eq!(
        supervisor
            .sweep_at(now + Duration::from_secs(601))
            .await
            .stopped,
        1
    );
}

#[tokio::test(start_paused = true)]
async fn initially_requested_or_closed_shutdown_exits_without_scanning() {
    for closed in [false, true] {
        let (controller, fake, _directory, targets) = fixture(1).await;
        let supervisor =
            IdleSupervisor::new(controller, targets, SupervisorConfig::default()).unwrap();
        let (send, receive) = watch::channel(!closed);
        if closed {
            drop(send);
        }
        let now = Instant::now() + Duration::from_secs(601);
        tokio::time::timeout(
            Duration::from_secs(1),
            supervisor.run_with_clock(receive, move || now),
        )
        .await
        .unwrap();
        assert!(fake.stops.lock().unwrap().is_empty());
        assert!(fake.inspections.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn validates_inventory_configuration_and_empty_sweeps() {
    let (controller, fake, _directory, targets) = fixture(1).await;
    for config in [
        SupervisorConfig {
            batch_size: 0,
            ..SupervisorConfig::default()
        },
        SupervisorConfig {
            batch_size: 65,
            ..SupervisorConfig::default()
        },
        SupervisorConfig {
            interval: Duration::ZERO,
            ..SupervisorConfig::default()
        },
        SupervisorConfig {
            interval: Duration::from_secs(301),
            ..SupervisorConfig::default()
        },
        SupervisorConfig {
            idle_timeout: Duration::from_secs(59),
            ..SupervisorConfig::default()
        },
        SupervisorConfig {
            idle_timeout: Duration::from_secs(86401),
            ..SupervisorConfig::default()
        },
        SupervisorConfig {
            stop_wait_timeout: Duration::ZERO,
            ..SupervisorConfig::default()
        },
        SupervisorConfig {
            stop_wait_timeout: Duration::from_secs(31),
            ..SupervisorConfig::default()
        },
    ] {
        assert!(matches!(
            IdleSupervisor::new(controller.clone(), targets.clone(), config),
            Err(SupervisorError::InvalidConfig)
        ));
    }
    for inventory in [
        vec![targets[0], targets[0]],
        vec![IdleTarget {
            owner: Uuid::nil(),
            ..targets[0]
        }],
        vec![IdleTarget {
            project: Uuid::nil(),
            ..targets[0]
        }],
        vec![targets[0]; 10001],
    ] {
        assert!(matches!(
            IdleSupervisor::new(controller.clone(), inventory, SupervisorConfig::default()),
            Err(SupervisorError::InvalidInventory)
        ));
    }
    let mut empty =
        IdleSupervisor::new(controller, Vec::new(), SupervisorConfig::default()).unwrap();
    assert_eq!(empty.sweep().await, SweepReport::default());
    assert!(fake.inspections.lock().unwrap().is_empty());
}

#[tokio::test]
async fn manual_stop_drains_every_lease_kind_without_waiting_for_idle_or_auto_waking() {
    let (controller, fake, _directory, targets) = fixture(4).await;
    let mut leases = Vec::new();
    for (target, kind) in targets.iter().zip([
        LeaseKind::Http,
        LeaseKind::Sftp,
        LeaseKind::Terminal,
        LeaseKind::Background,
    ]) {
        leases.push(
            controller
                .acquire(target.owner, target.project, kind)
                .await
                .unwrap(),
        );
        assert_eq!(
            controller.stop(target.owner, target.project).await,
            Err(ControlError::ActiveLeases)
        );
        assert!(matches!(
            controller.acquire(target.owner, target.project, kind).await,
            Err(ControlError::Disabled)
        ));
    }
    let mut supervisor = IdleSupervisor::new(
        controller.clone(),
        targets.clone(),
        SupervisorConfig::default(),
    )
    .unwrap();
    assert_eq!(supervisor.sweep().await.eligible, 0);
    assert!(fake.stops.lock().unwrap().is_empty());
    drop(leases);
    let report = supervisor.sweep().await;
    assert_eq!(
        (report.stopped, report.manual_stopped, report.failed),
        (4, 4, 0)
    );
    assert_eq!(supervisor.sweep().await.eligible, 0);
    assert_eq!(fake.stops.lock().unwrap().len(), 4);
    for target in targets {
        assert_eq!(
            controller
                .start(target.owner, target.project, Duration::from_secs(1))
                .await,
            Err(ControlError::Disabled)
        );
    }
}

#[tokio::test]
async fn stale_manual_drain_never_overrides_a_newer_enable() {
    let (controller, fake, _directory, targets) = fixture(1).await;
    let target = targets[0];
    let lease = controller
        .acquire(target.owner, target.project, LeaseKind::Http)
        .await
        .unwrap();
    assert_eq!(
        controller.stop(target.owner, target.project).await,
        Err(ControlError::ActiveLeases)
    );
    drop(lease);
    assert!(matches!(
        controller
            .stop_candidate_at(
                target.owner,
                target.project,
                Duration::from_secs(600),
                Instant::now()
            )
            .await
            .unwrap(),
        Some(StopReason::ManualDrain)
    ));
    controller
        .enable(target.owner, target.project)
        .await
        .unwrap();
    assert_eq!(
        controller
            .drain_manual_stop(target.owner, target.project)
            .await,
        Err(ControlError::Disabled)
    );
    assert!(fake.stops.lock().unwrap().is_empty());
    assert!(controller
        .acquire(target.owner, target.project, LeaseKind::Http)
        .await
        .is_ok());
}

#[tokio::test(start_paused = true)]
async fn queued_enable_survives_timeout_and_completed_manual_drain() {
    let (controller, fake, _directory, targets) = fixture(1).await;
    let target = targets[0];
    let lease = controller
        .acquire(target.owner, target.project, LeaseKind::Sftp)
        .await
        .unwrap();
    assert_eq!(
        controller.stop(target.owner, target.project).await,
        Err(ControlError::ActiveLeases)
    );
    drop(lease);
    *fake.blocked.lock().unwrap() = Some(target.project);
    let mut supervisor = IdleSupervisor::new(
        controller.clone(),
        targets,
        SupervisorConfig {
            stop_wait_timeout: Duration::from_secs(1),
            ..SupervisorConfig::default()
        },
    )
    .unwrap();
    let task = tokio::spawn(async move {
        let report = supervisor.sweep().await;
        (supervisor, report)
    });
    fake.entered.notified().await;
    let enable_controller = controller.clone();
    let enable_task =
        tokio::spawn(async move { enable_controller.enable(target.owner, target.project).await });
    tokio::time::advance(Duration::from_secs(1)).await;
    let (mut supervisor, report) = task.await.unwrap();
    assert_eq!((report.timed_out, report.stopped), (1, 0));
    assert_eq!(supervisor.sweep().await.eligible, 0);
    assert!(
        !enable_task.is_finished(),
        "enable is serialized behind the admitted stop"
    );
    fake.release.add_permits(1);
    enable_task.await.unwrap().unwrap();
    assert!(!*fake.running.lock().unwrap().get(&target.project).unwrap());
    assert_eq!(supervisor.sweep().await.eligible, 0);
    controller
        .start(target.owner, target.project, Duration::from_secs(1))
        .await
        .unwrap();
    assert!(controller
        .acquire(target.owner, target.project, LeaseKind::Http)
        .await
        .is_ok());
}

#[tokio::test]
async fn command_fences_defer_idle_sleep_and_manual_drain_until_released() {
    let (controller, fake, _directory, targets) = fixture(2).await;
    let lease = controller
        .acquire(targets[1].owner, targets[1].project, LeaseKind::Sftp)
        .await
        .unwrap();
    assert_eq!(
        controller.stop(targets[1].owner, targets[1].project).await,
        Err(ControlError::ActiveLeases)
    );
    drop(lease);
    for target in &targets {
        controller
            .fence_commands(target.owner, target.project)
            .await
            .unwrap();
    }
    let mut supervisor = IdleSupervisor::new(
        controller.clone(),
        targets.clone(),
        SupervisorConfig::default(),
    )
    .unwrap();
    let report = supervisor
        .sweep_at(Instant::now() + Duration::from_secs(601))
        .await;
    assert_eq!((report.eligible, report.stopped, report.failed), (0, 0, 0));
    assert_eq!(report.deferred, 2);
    assert!(fake.stops.lock().unwrap().is_empty());
    assert!(fake.inspections.lock().unwrap().is_empty());
    for target in &targets {
        controller
            .unfence_commands(target.owner, target.project)
            .await
            .unwrap();
    }
    let report = supervisor
        .sweep_at(Instant::now() + Duration::from_secs(601))
        .await;
    assert_eq!((report.stopped, report.manual_stopped), (2, 1));
}

#[tokio::test]
async fn background_stop_admitted_before_command_fence_finishes_normally() {
    let (controller, fake, _directory, targets) = fixture(1).await;
    let target = targets[0];
    *fake.blocked.lock().unwrap() = Some(target.project);
    let mut supervisor =
        IdleSupervisor::new(controller.clone(), targets, SupervisorConfig::default()).unwrap();
    let task = tokio::spawn(async move {
        supervisor
            .sweep_at(Instant::now() + Duration::from_secs(601))
            .await
    });
    fake.entered.notified().await;
    controller
        .fence_commands(target.owner, target.project)
        .await
        .unwrap();
    fake.release.add_permits(1);
    let report = task.await.unwrap();
    assert_eq!((report.stopped, report.failed, report.deferred), (1, 0, 0));
    assert!(!fake.running.lock().unwrap()[&target.project]);
    controller
        .unfence_commands(target.owner, target.project)
        .await
        .unwrap();
    controller
        .start(target.owner, target.project, Duration::from_secs(2))
        .await
        .unwrap();
}

#[tokio::test(start_paused = true)]
async fn report_observer_is_optional_and_retains_only_the_latest_sweep() {
    let (controller, fake, _directory, targets) = fixture(1).await;
    let supervisor = IdleSupervisor::new(
        controller,
        targets,
        SupervisorConfig {
            interval: Duration::from_secs(1),
            ..SupervisorConfig::default()
        },
    )
    .unwrap();
    let (shutdown, receive) = watch::channel(false);
    let (reports, mut observed) = watch::channel(SweepReport::default());
    let task = tokio::spawn(supervisor.run_reporting(receive, reports));
    settle().await;
    assert!(!observed.has_changed().unwrap());
    for _ in 0..3 {
        tokio::time::advance(Duration::from_secs(1)).await;
        settle().await;
    }
    assert!(observed.has_changed().unwrap());
    assert_eq!(
        *observed.borrow_and_update(),
        SweepReport {
            examined: 1,
            ..SweepReport::default()
        }
    );
    assert!(!observed.has_changed().unwrap());
    assert!(fake.stops.lock().unwrap().is_empty());
    drop(observed);
    tokio::time::advance(Duration::from_secs(1)).await;
    settle().await;
    assert!(!task.is_finished());
    shutdown.send(true).unwrap();
    task.await.unwrap();
}

#[tokio::test]
async fn late_process_veto_defers_only_its_project_and_allows_later_sleep() {
    let (controller, fake, _directory, targets) = fixture(2).await;
    let mut supervisor =
        IdleSupervisor::new(controller, targets.clone(), SupervisorConfig::default()).unwrap();
    *fake.active_process.lock().unwrap() = Some(targets[0].project);
    let first = supervisor
        .sweep_at(Instant::now() + Duration::from_secs(601))
        .await;
    assert_eq!(
        (first.eligible, first.stopped, first.deferred, first.failed),
        (2, 1, 1, 0)
    );
    assert_eq!(*fake.stops.lock().unwrap(), vec![targets[1].project]);
    *fake.active_process.lock().unwrap() = None;
    assert_eq!(supervisor.sweep().await.eligible, 0);
    let retry = supervisor
        .sweep_at(Instant::now() + Duration::from_secs(601))
        .await;
    assert_eq!(
        (retry.eligible, retry.stopped, retry.deferred, retry.failed),
        (1, 1, 0, 0)
    );
    assert_eq!(
        *fake.stops.lock().unwrap(),
        vec![targets[1].project, targets[0].project]
    );
}
