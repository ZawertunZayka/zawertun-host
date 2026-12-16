//! Resource admission around existing project container operations.
//!
//! This adapter needs a complete, independently verified managed-container
//! inventory and an exclusive writer handoff before construction. Profiles
//! must match actual Docker memory/CPU limits, not tenant input. It does not
//! discover containers, set Docker limits, authorize users or persist state.
//! No reservation is released merely because a future is cancelled.
use crate::{
    control::{ContainerOperations, ControlError},
    ProjectState,
};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::sync::{Mutex as AsyncMutex, Semaphore};
use uuid::Uuid;
use zawertun_resource_policy::{
    reservations::{Kind, Ledger, Observation, Request, Token},
    MetricError,
};

pub trait Metrics: Send + Sync + 'static {
    /// Blocking read of trusted host/workload-cgroup metrics. Called only on
    /// bounded blocking workers, inside the ledger's atomic admission lock.
    fn read(&self) -> Result<Observation, MetricError>;
}

pub struct LinuxMetrics {
    pub cgroup_root: PathBuf,
    pub workload_scope: PathBuf,
}
impl Metrics for LinuxMetrics {
    fn read(&self) -> Result<Observation, MetricError> {
        Observation::read(&self.cgroup_root, &self.workload_scope)
    }
}

/// Supplied only after checking owner identity and actual Docker limits for
/// every managed project. Non-project companion resources must also be listed
/// in `other_running` when constructing the adapter.
#[derive(Clone, Copy)]
pub struct VerifiedProject {
    pub project: Uuid,
    pub owner: Uuid,
    pub request: Request,
    pub running: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum InventoryError {
    Invalid,
    Ledger(zawertun_resource_policy::reservations::Error),
}

#[derive(Clone, Copy)]
struct Held {
    token: Token,
    uncertain: bool,
}
struct Project {
    owner: Uuid,
    request: Request,
    held: Mutex<Option<Held>>,
    operation: Arc<AsyncMutex<()>>,
}
struct Inner<O, M> {
    operations: O,
    metrics: M,
    ledger: Ledger,
    projects: HashMap<Uuid, Arc<Project>>,
    blocking: Arc<Semaphore>,
}
pub struct BudgetedOperations<O: ContainerOperations, M: Metrics>(Arc<Inner<O, M>>);
impl<O: ContainerOperations, M: Metrics> Clone for BudgetedOperations<O, M> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}
impl<O: ContainerOperations, M: Metrics> BudgetedOperations<O, M> {
    pub(crate) fn reservation_summary(
        &self,
    ) -> Result<zawertun_resource_policy::reservations::ReservationSummary, InventoryError> {
        self.0.ledger.summary().map_err(InventoryError::Ledger)
    }

    pub(crate) fn inner_operations(&self) -> &O {
        &self.0.operations
    }
    /// Consume an unreconciled ledger. `other_running` contains every managed
    /// SFTP/net2ftp companion, accounted even though this adapter cannot mutate
    /// them. Their reservations remain held for this adapter's entire lifetime.
    pub fn from_verified_inventory(
        operations: O,
        metrics: M,
        ledger: Ledger,
        inventory: Vec<VerifiedProject>,
        other_running: Vec<Request>,
        blocking_workers: usize,
    ) -> Result<Self, InventoryError> {
        if inventory.len() > 10000
            || !(1..=16).contains(&blocking_workers)
            || other_running
                .iter()
                .any(|r| r.resource.kind == Kind::Project)
        {
            return Err(InventoryError::Invalid);
        }
        let mut projects = HashMap::new();
        let mut running = Vec::new();
        for item in inventory {
            if item.request.resource.kind != Kind::Project
                || item.request.resource.project != *item.project.as_bytes()
                || item.request.memory_bytes == 0
                || item.request.cpu_millis == 0
            {
                return Err(InventoryError::Invalid);
            }
            if item.running {
                running.push(item.request);
            }
            if projects
                .insert(
                    item.project,
                    Arc::new(Project {
                        owner: item.owner,
                        request: item.request,
                        held: Mutex::new(None),
                        operation: Arc::new(AsyncMutex::new(())),
                    }),
                )
                .is_some()
            {
                return Err(InventoryError::Invalid);
            }
        }
        // Never allow a companion to refer to an unregistered project.
        if other_running
            .iter()
            .any(|r| !projects.contains_key(&Uuid::from_bytes(r.resource.project)))
        {
            return Err(InventoryError::Invalid);
        }
        let project_count = running.len();
        running.extend(other_running);
        let tokens = ledger.reconcile(&running).map_err(InventoryError::Ledger)?;
        for (request, token) in running.iter().zip(tokens).take(project_count) {
            let entry = projects
                .get(&Uuid::from_bytes(request.resource.project))
                .expect("verified inventory");
            *entry.held.lock().map_err(|_| InventoryError::Invalid)? = Some(Held {
                token,
                uncertain: false,
            });
        }
        Ok(Self(Arc::new(Inner {
            operations,
            metrics,
            ledger,
            projects,
            blocking: Arc::new(Semaphore::new(blocking_workers)),
        })))
    }

    fn project(&self, project: Uuid) -> Result<Arc<Project>, ControlError> {
        self.0
            .projects
            .get(&project)
            .cloned()
            .ok_or(ControlError::NotFound)
    }

    /// Explicit recovery only after independently establishing Docker quiescence
    /// and after all prior admitted operations ended. A timed-out HTTP request
    /// does not establish that the Docker daemon finished its operation.
    pub async fn reconcile_project(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> Result<ProjectState, ControlError> {
        let entry = self.project(project)?;
        if entry.owner != owner {
            return Err(ControlError::NotFound);
        }
        let _guard = entry.operation.lock().await;
        let state = self.0.operations.inspect(project, owner).await?;
        self.observe(&entry, &state)?;
        Ok(state)
    }

    fn observe(&self, entry: &Project, state: &ProjectState) -> Result<(), ControlError> {
        let mut held = entry
            .held
            .lock()
            .map_err(|_| ControlError::NeedsReconcile)?;
        match (state.running, state.status.as_str(), *held) {
            (true, "running", Some(reservation)) => {
                self.0
                    .ledger
                    .mark_running(reservation.token)
                    .map_err(|_| ControlError::NeedsReconcile)?;
                *held = Some(Held {
                    uncertain: false,
                    ..reservation
                });
                Ok(())
            }
            (false, "created" | "exited", reservation) => {
                if let Some(reservation) = reservation {
                    self.0
                        .ledger
                        .release_if_stopped(reservation.token, |_| Ok(true))
                        .map_err(|_| ControlError::NeedsReconcile)?;
                }
                *held = None;
                Ok(())
            }
            _ => Err(ControlError::NeedsReconcile),
        }
    }
}

impl<O: ContainerOperations, M: Metrics> ContainerOperations for BudgetedOperations<O, M> {
    async fn inspect(&self, project: Uuid, owner: Uuid) -> Result<ProjectState, ControlError> {
        let entry = self.project(project)?;
        if entry.owner != owner {
            return Err(ControlError::NotFound);
        }
        let _guard = entry.operation.lock().await;
        let held = *entry
            .held
            .lock()
            .map_err(|_| ControlError::NeedsReconcile)?;
        if held.is_some_and(|r| r.uncertain) {
            return Err(ControlError::NeedsReconcile);
        }
        let state = self.0.operations.inspect(project, owner).await?;
        // An unexpected running container must never be treated as free.
        if state.running && held.is_none() {
            return Err(ControlError::NeedsReconcile);
        }
        Ok(state)
    }

    async fn start(&self, project: Uuid) -> Result<(), ControlError> {
        let entry = self.project(project)?;
        let guard = entry.operation.clone().lock_owned().await;
        if entry
            .held
            .lock()
            .map_err(|_| ControlError::NeedsReconcile)?
            .is_some()
        {
            return Err(ControlError::NeedsReconcile);
        }
        let before = self.0.operations.inspect(project, entry.owner).await?;
        if before.running || !matches!(before.status.as_str(), "created" | "exited") {
            return Err(ControlError::NeedsReconcile);
        }
        let slot = self
            .0
            .blocking
            .clone()
            .try_acquire_owned()
            .map_err(|_| ControlError::Busy)?;
        let inner = self.0.clone();
        let reserved = entry.clone();
        // The blocking task owns both the operation lock and reservation slot.
        // If this async caller is cancelled, it still stores the token before
        // releasing the lock; a new start cannot lose or overwrite that token.
        let _guard = tokio::task::spawn_blocking(move || {
            let _slot = slot;
            let mut held = reserved
                .held
                .lock()
                .map_err(|_| ControlError::NeedsReconcile)?;
            let token = inner
                .ledger
                .reserve(reserved.request, || inner.metrics.read())
                .map_err(|_| ControlError::ResourceDenied)?;
            *held = Some(Held {
                token,
                uncertain: true,
            });
            Ok::<_, ControlError>(guard)
        })
        .await
        .map_err(|_| ControlError::OperationPanicked)??;
        self.0.operations.start(project).await?;
        // Docker has accepted start. A subsequent inspect Busy is NOT the
        // pre-mutation admission Busy promised by ContainerOperations::start.
        // Keep the uncertain reservation and require independent recovery for
        // every failed confirmation; never advertise this outcome as retryable.
        let after = self
            .0
            .operations
            .inspect(project, entry.owner)
            .await
            .map_err(|_| ControlError::NeedsReconcile)?;
        self.observe(&entry, &after)?;
        if after.running {
            Ok(())
        } else {
            Err(ControlError::InvalidState)
        }
    }

    async fn stop(&self, project: Uuid) -> Result<(), ControlError> {
        let entry = self.project(project)?;
        let _guard = entry.operation.lock().await;
        {
            let mut held = entry
                .held
                .lock()
                .map_err(|_| ControlError::NeedsReconcile)?;
            if held.is_some_and(|r| r.uncertain) {
                return Err(ControlError::NeedsReconcile);
            }
            if let Some(reservation) = held.as_mut() {
                reservation.uncertain = true;
            }
        }
        // Keep the reservation uncertain on every failed inspection/mutation.
        let before = self.0.operations.inspect(project, entry.owner).await?;
        if !before.running {
            self.observe(&entry, &before)?;
            return Ok(());
        }
        if entry
            .held
            .lock()
            .map_err(|_| ControlError::NeedsReconcile)?
            .is_none()
        {
            return Err(ControlError::NeedsReconcile);
        }
        if let Err(error) = self.0.operations.stop(project).await {
            if error == ControlError::ActiveLeases {
                // A verified, pre-mutation refusal keeps the full reservation.
                self.observe(&entry, &before)?;
            }
            return Err(error);
        }
        let after = self.0.operations.inspect(project, entry.owner).await?;
        self.observe(&entry, &after)?;
        if after.running {
            Err(ControlError::InvalidState)
        } else {
            Ok(())
        }
    }
}
