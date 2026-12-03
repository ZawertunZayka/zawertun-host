//! Serialized start/stop operations for already-created managed containers.
//!
//! This is an experimental control layer, not yet wired to the backend or the
//! durable intent store. A caller must authorize `owner` before calling it.
//! Do not enable it until the startup reconciliation and legacy-writer handoff
//! are in place.

use crate::{InspectError, Inspector, ProjectState};
use bollard::Docker;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::Duration,
};
use tokio::sync::{Mutex, OwnedMutexGuard};
use uuid::Uuid;
use zawertun_scheduler::{Scheduler, StartError};

type ProjectLocks = Arc<Mutex<HashMap<Uuid, Weak<Mutex<()>>>>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ControlError {
    NotFound,
    DockerUnavailable,
    Busy,
    QueueFull,
    QueueTimeout,
    WaitTimeout,
    OwnerConflict,
    InvalidState,
    OperationFailed,
    OperationPanicked,
    SupervisorStopped,
}

/// Restricted surface used by the control layer and deterministic tests.
pub trait ContainerOperations: Send + Sync + 'static {
    fn inspect(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> impl std::future::Future<Output = Result<ProjectState, ControlError>> + Send;
    fn start(
        &self,
        project: Uuid,
    ) -> impl std::future::Future<Output = Result<(), ControlError>> + Send;
    fn stop(
        &self,
        project: Uuid,
    ) -> impl std::future::Future<Output = Result<(), ControlError>> + Send;
}

#[derive(Clone)]
pub struct BollardOperations {
    docker: Docker,
    inspector: Inspector,
}

impl BollardOperations {
    pub fn new(docker: Docker) -> Self {
        Self {
            inspector: Inspector::new(docker.clone()),
            docker,
        }
    }
    fn container_name(project: Uuid) -> String {
        format!("zh-p-{project}")
    }
}

impl ContainerOperations for BollardOperations {
    async fn inspect(&self, project: Uuid, owner: Uuid) -> Result<ProjectState, ControlError> {
        self.inspector
            .project_state(project, owner)
            .await
            .map_err(map_inspect)
    }
    async fn start(&self, project: Uuid) -> Result<(), ControlError> {
        self.docker
            .start_container(&Self::container_name(project), None)
            .await
            .map_err(|_| ControlError::DockerUnavailable)
    }
    async fn stop(&self, project: Uuid) -> Result<(), ControlError> {
        self.docker
            .stop_container(&Self::container_name(project), None)
            .await
            .map_err(|_| ControlError::DockerUnavailable)
    }
}

fn map_inspect(error: InspectError) -> ControlError {
    match error {
        InspectError::InvalidIdentity => ControlError::NotFound,
        InspectError::Unavailable => ControlError::DockerUnavailable,
        InspectError::Busy => ControlError::Busy,
    }
}

#[derive(Clone)]
pub struct RuntimeControl<O: ContainerOperations> {
    operations: Arc<O>,
    scheduler: Scheduler,
    project_locks: ProjectLocks,
}

impl<O: ContainerOperations> RuntimeControl<O> {
    pub fn new(operations: O, scheduler: Scheduler) -> Self {
        Self {
            operations: Arc::new(operations),
            scheduler,
            project_locks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Starts only a pre-existing, correctly-labelled project container.
    /// Requests are bounded and fairly queued by the scheduler. The backend
    /// must pass the owner from its authenticated project lookup.
    pub async fn start(
        &self,
        owner: Uuid,
        project: Uuid,
        wait: Duration,
    ) -> Result<(), ControlError> {
        let operations = self.operations.clone();
        let locks = self.project_locks.clone();
        self.scheduler
            .start_for(owner, project, wait, move || async move {
                let _guard = project_lock(&locks, project).await;
                let before = operations.inspect(project, owner).await.map_err(|_| ())?;
                if before.running {
                    return Ok(());
                }
                if !matches!(before.status.as_str(), "created" | "exited") {
                    return Err(());
                }
                operations.start(project).await.map_err(|_| ())?;
                let after = operations.inspect(project, owner).await.map_err(|_| ())?;
                if after.running {
                    Ok(())
                } else {
                    Err(())
                }
            })
            .await
            .map_err(map_queue)
    }

    /// Stops only the exact project's running container and verifies the
    /// result. It shares a per-project lock with queued starts, so a delayed
    /// start cannot race a stop. Resource reservations remain the caller's
    /// responsibility until this method confirms the stopped state.
    pub async fn stop(&self, owner: Uuid, project: Uuid) -> Result<(), ControlError> {
        let _guard = project_lock(&self.project_locks, project).await;
        let before = self.operations.inspect(project, owner).await?;
        if !before.running {
            return Ok(());
        }
        self.operations.stop(project).await?;
        let after = self.operations.inspect(project, owner).await?;
        if after.running {
            Err(ControlError::InvalidState)
        } else {
            Ok(())
        }
    }
}

async fn project_lock(locks: &ProjectLocks, project: Uuid) -> OwnedMutexGuard<()> {
    let lock = {
        let mut locks = locks.lock().await;
        locks.retain(|_, lock| lock.strong_count() > 0);
        if let Some(lock) = locks.get(&project).and_then(Weak::upgrade) {
            lock
        } else {
            let lock = Arc::new(Mutex::new(()));
            locks.insert(project, Arc::downgrade(&lock));
            lock
        }
    };
    lock.lock_owned().await
}

fn map_queue(error: StartError) -> ControlError {
    match error {
        StartError::QueueFull => ControlError::QueueFull,
        StartError::QueueTimeout => ControlError::QueueTimeout,
        StartError::WaitTimeout => ControlError::WaitTimeout,
        StartError::OwnerConflict => ControlError::OwnerConflict,
        StartError::OperationFailed => ControlError::OperationFailed,
        StartError::OperationPanicked => ControlError::OperationPanicked,
        StartError::SupervisorStopped => ControlError::SupervisorStopped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    struct FakeOps {
        owner: Uuid,
        running: AtomicBool,
        starts: AtomicUsize,
        stops: AtomicUsize,
    }
    impl ContainerOperations for FakeOps {
        async fn inspect(&self, _project: Uuid, owner: Uuid) -> Result<ProjectState, ControlError> {
            if owner != self.owner {
                return Err(ControlError::NotFound);
            }
            let running = self.running.load(Ordering::SeqCst);
            Ok(ProjectState {
                running,
                status: if running { "running" } else { "exited" }.into(),
                exit_code: 0,
            })
        }
        async fn start(&self, _project: Uuid) -> Result<(), ControlError> {
            self.starts.fetch_add(1, Ordering::SeqCst);
            self.running.store(true, Ordering::SeqCst);
            Ok(())
        }
        async fn stop(&self, _project: Uuid) -> Result<(), ControlError> {
            self.stops.fetch_add(1, Ordering::SeqCst);
            self.running.store(false, Ordering::SeqCst);
            Ok(())
        }
    }
    fn setup(owner: Uuid) -> (RuntimeControl<FakeOps>, Arc<FakeOps>) {
        let ops = Arc::new(FakeOps {
            owner,
            running: AtomicBool::new(false),
            starts: AtomicUsize::new(0),
            stops: AtomicUsize::new(0),
        });
        let scheduler = Scheduler::new(1, 3, Duration::from_secs(2)).unwrap();
        (
            RuntimeControl {
                operations: ops.clone(),
                scheduler,
                project_locks: Arc::new(Mutex::new(HashMap::new())),
            },
            ops,
        )
    }
    fn id(value: u128) -> Uuid {
        Uuid::from_u128(value)
    }

    #[tokio::test]
    async fn start_and_stop_are_verified_and_idempotent() {
        let owner = id(1);
        let project = id(2);
        let (control, ops) = setup(owner);
        control
            .start(owner, project, Duration::from_secs(1))
            .await
            .unwrap();
        control
            .start(owner, project, Duration::from_secs(1))
            .await
            .unwrap();
        assert_eq!(ops.starts.load(Ordering::SeqCst), 1);
        control.stop(owner, project).await.unwrap();
        control.stop(owner, project).await.unwrap();
        assert_eq!(ops.stops.load(Ordering::SeqCst), 1);
        assert!(!ops.running.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn mismatched_owner_cannot_start_or_stop_a_project() {
        let owner = id(3);
        let project = id(4);
        let (control, ops) = setup(owner);
        assert_eq!(
            control.start(id(5), project, Duration::from_secs(1)).await,
            Err(ControlError::OperationFailed)
        );
        assert_eq!(
            control.stop(id(6), project).await,
            Err(ControlError::NotFound)
        );
        assert_eq!(ops.starts.load(Ordering::SeqCst), 0);
        assert_eq!(ops.stops.load(Ordering::SeqCst), 0);
    }
}
