//! Serialized start/stop operations for already-created managed containers.
//!
//! This is an experimental control layer, not yet wired to the backend or the
//! durable intent store. A caller must authorize `owner` before calling it.
//! Do not enable it until the startup reconciliation and legacy-writer handoff
//! are in place.

use crate::intent::StartGuard;
use crate::{
    inventory::VerifiedResourceProfile, writer_lock::WriterLock, InspectError, ProjectState,
};
use bollard::{
    models::ContainerStateStatusEnum, query_parameters::StopContainerOptionsBuilder, Docker,
};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::Duration,
};
use tokio::sync::{Mutex, Semaphore};
use uuid::Uuid;
use zawertun_scheduler::{OperationError, Scheduler, StartError};

use zawertun_project_lifecycle::{
    Desired, Error as LifecycleError, Lease, LeaseKind, Lifecycle, Next, Observed, Runtime, Ticket,
};

type Registry = Arc<Mutex<HashMap<Uuid, Arc<Project>>>>;
struct Project {
    owner: Uuid,
    lifecycle: Lifecycle,
    operation: Mutex<()>,
    // Wait out only the transient Unknown during a wake's identity check.
    // Stop and intent changes must never wait for readers of this gate.
    inspection: tokio::sync::RwLock<()>,
    intent_gate: std::sync::Mutex<()>,
    epoch: std::sync::atomic::AtomicU64,
    command_fenced: std::sync::atomic::AtomicBool,
}

// A panicking or cancelled supervisor never leaves a transition looking safe.
struct Transition {
    lifecycle: Lifecycle,
    ticket: Option<Ticket>,
}
impl Transition {
    fn finish(mut self, observed: Observed) -> Result<Next, ControlError> {
        self.lifecycle
            .finish(self.ticket.take().expect("transition ticket"), observed)
            .map_err(|_| ControlError::InvalidState)
    }
}
impl Drop for Transition {
    fn drop(&mut self) {
        if let Some(ticket) = self.ticket.take() {
            let _ = self.lifecycle.finish(ticket, Observed::Unknown);
        }
    }
}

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
    Disabled,
    ActiveLeases,
    NeedsReconcile,
    RegistryFull,
    IdleTooSoon,
    AuthorizationUnavailable,
    ResourceDenied,
    CommandFenced,
}

/// Internal maintenance work; deciding to drain never reasserts an old intent.
#[derive(Clone, Copy)]
pub(crate) enum StopReason {
    Idle,
    ManualDrain,
}

/// Restricted surface used by the control layer and deterministic tests.
/// A start returning ResourceDenied or Busy must not have attempted a Docker
/// mutation. A stop returning ActiveLeases must have verified the running
/// identity without sending a stop. Other errors leave the outcome uncertain.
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
    containers: Arc<HashMap<Uuid, PinnedContainer>>,
    inspect_slots: Arc<Semaphore>,
}

struct PinnedContainer {
    owner: Uuid,
    id: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PinnedInventoryError {
    Invalid,
    DuplicateProject,
    DuplicateContainer,
}

impl BollardOperations {
    /// Trusted startup input only, after complete inventory verification and
    /// exclusive writer handoff. Resource profiles alone do not verify mounts,
    /// network isolation, capabilities, cgroups or Docker restart policies.
    /// The immutable mapping cannot be replaced through a tenant request.
    pub fn from_verified_inventory(
        docker: Docker,
        inventory: Vec<VerifiedResourceProfile>,
    ) -> Result<Self, PinnedInventoryError> {
        if inventory.len() > 10000 {
            return Err(PinnedInventoryError::Invalid);
        }
        let mut containers = HashMap::with_capacity(inventory.len());
        let mut ids = HashSet::with_capacity(inventory.len());
        for profile in inventory {
            let project = profile.project.project;
            let owner = profile.project.owner;
            let id = profile.container_id;
            if project.is_nil()
                || owner.is_nil()
                || id.len() != 64
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            {
                return Err(PinnedInventoryError::Invalid);
            }
            if !ids.insert(id.clone()) {
                return Err(PinnedInventoryError::DuplicateContainer);
            }
            if containers
                .insert(project, PinnedContainer { owner, id })
                .is_some()
            {
                return Err(PinnedInventoryError::DuplicateProject);
            }
        }
        Ok(Self {
            // A read-only discovery client may have a five-second timeout.
            // Mutations need time for the explicit graceful stop plus delivery;
            // inspection retains its independent five-second outer deadline.
            docker: docker.with_timeout(Duration::from_secs(20)),
            containers: Arc::new(containers),
            inspect_slots: Arc::new(Semaphore::new(8)),
        })
    }
    pub(crate) async fn terminal_binding(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> Option<(Docker, String)> {
        if !self.inspect(project, owner).await.ok()?.running {
            return None;
        }
        Some((
            self.docker.clone(),
            self.container(project).ok()?.id.clone(),
        ))
    }
    fn container(&self, project: Uuid) -> Result<&PinnedContainer, ControlError> {
        self.containers.get(&project).ok_or(ControlError::NotFound)
    }
}

impl BollardOperations {
    async fn inspect_pinned(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> Result<(ProjectState, bool, Option<i64>), ControlError> {
        let container = self.container(project)?;
        if container.owner != owner {
            return Err(ControlError::NotFound);
        }
        let _slot = self
            .inspect_slots
            .try_acquire()
            .map_err(|_| ControlError::Busy)?;
        let inspected = tokio::time::timeout(
            Duration::from_secs(5),
            self.docker.inspect_container(&container.id, None),
        )
        .await
        .map_err(|_| ControlError::DockerUnavailable)?
        .map_err(|_| ControlError::DockerUnavailable)?;
        if inspected.id.as_deref() != Some(container.id.as_str()) {
            return Err(ControlError::NotFound);
        }
        let state = inspected
            .state
            .as_ref()
            .ok_or(ControlError::DockerUnavailable)?;
        if state.paused != Some(false)
            || state.restarting != Some(false)
            || state.dead != Some(false)
            || !matches!(
                state.status,
                Some(
                    ContainerStateStatusEnum::RUNNING
                        | ContainerStateStatusEnum::CREATED
                        | ContainerStateStatusEnum::EXITED
                )
            )
        {
            return Err(ControlError::DockerUnavailable);
        }
        let pid = state.pid;
        let has_exec = inspected
            .exec_ids
            .as_ref()
            .is_some_and(|ids| !ids.is_empty());
        let state = crate::validate_project(inspected, project, owner).map_err(map_inspect)?;
        Ok((state, has_exec, pid))
    }
}
impl ContainerOperations for BollardOperations {
    async fn inspect(&self, project: Uuid, owner: Uuid) -> Result<ProjectState, ControlError> {
        self.inspect_pinned(project, owner)
            .await
            .map(|(state, _, _)| state)
    }
    async fn start(&self, project: Uuid) -> Result<(), ControlError> {
        let container = self.container(project)?;
        self.docker
            .start_container(&container.id, None)
            .await
            .map_err(|_| ControlError::DockerUnavailable)
    }
    async fn stop(&self, project: Uuid) -> Result<(), ControlError> {
        let container = self.container(project)?;
        // A surviving Docker exec may predate the in-memory activity book.
        // Presence vetoes stop. Absence alone never proves quiescence.
        let (state, has_exec, pid) = self.inspect_pinned(project, container.owner).await?;
        if has_exec {
            return if state.running && state.status == "running" {
                Err(ControlError::ActiveLeases)
            } else {
                Err(ControlError::NeedsReconcile)
            };
        }
        if state.running {
            let _slot = self
                .inspect_slots
                .try_acquire()
                .map_err(|_| ControlError::Busy)?;
            crate::process_guard::check(&self.docker, &container.id, pid).await?;
        }
        let options = StopContainerOptionsBuilder::default()
            .signal("SIGTERM")
            .t(10)
            .build();
        tokio::time::timeout(
            Duration::from_secs(20),
            self.docker.stop_container(&container.id, Some(options)),
        )
        .await
        .map_err(|_| ControlError::DockerUnavailable)?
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

pub struct RuntimeControl<O: ContainerOperations, G: StartGuard> {
    operations: Arc<O>,
    scheduler: Scheduler,
    projects: Registry,
    stop_slots: Arc<Semaphore>,
    writer: Arc<WriterLock>,
    guard: Arc<G>,
}
impl<O: ContainerOperations, G: StartGuard> Clone for RuntimeControl<O, G> {
    fn clone(&self) -> Self {
        Self {
            operations: self.operations.clone(),
            scheduler: self.scheduler.clone(),
            projects: self.projects.clone(),
            stop_slots: self.stop_slots.clone(),
            writer: self.writer.clone(),
            guard: self.guard.clone(),
        }
    }
}

impl<O: ContainerOperations, G: StartGuard> RuntimeControl<O, G> {
    pub(crate) fn operations(&self) -> &O {
        &self.operations
    }
    pub fn new(operations: O, scheduler: Scheduler, writer: WriterLock, guard: G) -> Self {
        Self {
            operations: Arc::new(operations),
            scheduler,
            projects: Arc::new(Mutex::new(HashMap::new())),
            stop_slots: Arc::new(Semaphore::new(8)),
            writer: Arc::new(writer),
            guard: Arc::new(guard),
        }
    }

    /// Bootstrap only after exclusive writer handoff. The trusted caller loads
    /// desired state from PostgreSQL; every registered project starts Unknown.
    /// Registration neither inspects nor changes Docker. No eviction is allowed:
    /// forgetting a manual stop or uncertain outcome would reopen admissions.
    pub async fn register(
        &self,
        owner: Uuid,
        project: Uuid,
        desired: Desired,
    ) -> Result<(), ControlError> {
        let mut projects = self.projects.lock().await;
        if projects.contains_key(&project) {
            return Err(ControlError::InvalidState);
        }
        if projects.len() >= 10000 {
            return Err(ControlError::RegistryFull);
        }
        projects.insert(
            project,
            Arc::new(Project {
                owner,
                lifecycle: Lifecycle::new(project, desired, Observed::Unknown),
                operation: Mutex::new(()),
                inspection: tokio::sync::RwLock::new(()),
                intent_gate: std::sync::Mutex::new(()),
                epoch: std::sync::atomic::AtomicU64::new(0),
                command_fenced: std::sync::atomic::AtomicBool::new(false),
            }),
        );
        Ok(())
    }

    /// Internal startup identity snapshot; never a tenant-selected inventory.
    pub(crate) async fn command_targets(&self) -> Result<Vec<(Uuid, Uuid)>, ControlError> {
        let registry = self.projects.lock().await;
        let mut targets = Vec::with_capacity(registry.len());
        for (project, entry) in registry.iter() {
            if entry
                .command_fenced
                .load(std::sync::atomic::Ordering::SeqCst)
                || entry.lifecycle.snapshot().map_err(map_lifecycle)?.runtime == Runtime::Unknown
            {
                return Err(ControlError::NeedsReconcile);
            }
            targets.push((*project, entry.owner));
        }
        Ok(targets)
    }

    /// Called only by the durable coordinator's owned command task, BEFORE CAS.
    /// Existing accepted mutations/leases can drain, but old queued wakes lose
    /// their epoch and no fresh wake or lease crosses this admission boundary.
    pub(crate) async fn fence_commands(
        &self,
        owner: Uuid,
        project: Uuid,
    ) -> Result<(), ControlError> {
        use std::sync::atomic::Ordering;
        let entry = self.project(owner, project).await?;
        let _intent = entry
            .intent_gate
            .lock()
            .map_err(|_| ControlError::InvalidState)?;
        if entry.command_fenced.swap(true, Ordering::SeqCst) {
            return Err(ControlError::NeedsReconcile);
        }
        entry
            .epoch
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_add(1))
            .map_err(|_| ControlError::InvalidState)?;
        Ok(())
    }

    /// Never called after an ambiguous commit/local failure. A new complete
    /// recovery creates a fresh registry only after independent quiescence.
    pub(crate) async fn unfence_commands(
        &self,
        owner: Uuid,
        project: Uuid,
    ) -> Result<(), ControlError> {
        let entry = self.project(owner, project).await?;
        let _intent = entry
            .intent_gate
            .lock()
            .map_err(|_| ControlError::InvalidState)?;
        entry
            .command_fenced
            .store(false, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    async fn project(&self, owner: Uuid, project: Uuid) -> Result<Arc<Project>, ControlError> {
        self.projects
            .lock()
            .await
            .get(&project)
            .filter(|p| p.owner == owner)
            .cloned()
            .ok_or(ControlError::NotFound)
    }

    /// Reconcile under the same lock as Docker mutations, after every admitted
    /// operation ended. Unknown outcomes never implicitly become retryable.
    pub async fn reconcile(&self, owner: Uuid, project: Uuid) -> Result<Next, ControlError> {
        let entry = self.project(owner, project).await?;
        let _guard = entry.operation.lock().await;
        entry
            .lifecycle
            .reconcile(Observed::Unknown)
            .map_err(map_lifecycle)?;
        let observed = observe(self.operations.inspect(project, owner).await)?;
        entry.lifecycle.reconcile(observed).map_err(map_lifecycle)
    }

    /// Explicit enable, called only after the trusted backend persists intent.
    /// This does not start Docker or bypass an Unknown runtime state.
    pub async fn enable(&self, owner: Uuid, project: Uuid) -> Result<(), ControlError> {
        use std::sync::atomic::Ordering;
        let entry = self.project(owner, project).await?;
        let _guard = entry.operation.lock().await;
        let epoch = {
            let _intent = entry
                .intent_gate
                .lock()
                .map_err(|_| ControlError::InvalidState)?;
            entry.epoch.load(Ordering::SeqCst)
        };
        self.guard.authorize_start(project, owner).await?;
        let _intent = entry
            .intent_gate
            .lock()
            .map_err(|_| ControlError::InvalidState)?;
        if entry.epoch.load(Ordering::SeqCst) != epoch {
            return Err(ControlError::Disabled);
        }
        entry.lifecycle.manual_enable().map_err(map_lifecycle)?;
        Ok(())
    }

    /// Reject disabled/blocked/uncertain targets before allocating a remote
    /// activity reservation. Start and acquire still recheck after queuing.
    pub(crate) async fn admit_activity(
        &self,
        owner: Uuid,
        project: Uuid,
    ) -> Result<(), ControlError> {
        let entry = self.project(owner, project).await?;
        self.guard.authorize_start(project, owner).await?;
        let _inspection = entry.inspection.read().await;
        let _intent = entry
            .intent_gate
            .lock()
            .map_err(|_| ControlError::InvalidState)?;
        if entry
            .command_fenced
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err(ControlError::Busy);
        }
        let state = entry.lifecycle.snapshot().map_err(map_lifecycle)?;
        if state.desired != Desired::Enabled {
            return Err(ControlError::Disabled);
        }
        if state.runtime == Runtime::Unknown {
            return Err(ControlError::NeedsReconcile);
        }
        Ok(())
    }

    pub async fn acquire(
        &self,
        owner: Uuid,
        project: Uuid,
        kind: LeaseKind,
    ) -> Result<Lease, ControlError> {
        let entry = self.project(owner, project).await?;
        if entry
            .command_fenced
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err(ControlError::Busy);
        }
        self.guard.authorize_start(project, owner).await?;
        let _inspection = entry.inspection.read().await;
        let _intent = entry
            .intent_gate
            .lock()
            .map_err(|_| ControlError::InvalidState)?;
        if entry
            .command_fenced
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err(ControlError::Busy);
        }
        entry.lifecycle.acquire(kind).map_err(map_lifecycle)
    }

    /// A queued wake captures an epoch. Manual stop invalidates it even if the
    /// project is explicitly enabled again before that queued wake executes.
    pub async fn start(
        &self,
        owner: Uuid,
        project: Uuid,
        wait: Duration,
    ) -> Result<(), ControlError> {
        use std::sync::atomic::Ordering;
        let entry = self.project(owner, project).await?;
        let epoch = entry.epoch.load(Ordering::SeqCst);
        if entry.command_fenced.load(Ordering::SeqCst) {
            return Err(ControlError::Busy);
        }
        let started = tokio::time::Instant::now();
        let snapshot = {
            let _inspection = tokio::time::timeout(wait, entry.inspection.read())
                .await
                .map_err(|_| ControlError::Busy)?;
            entry.lifecycle.snapshot().map_err(map_lifecycle)?
        };
        let wait = wait.saturating_sub(started.elapsed());
        if snapshot.desired != Desired::Enabled {
            return Err(ControlError::Disabled);
        }
        if snapshot.runtime == Runtime::Unknown {
            return Err(ControlError::NeedsReconcile);
        }
        self.guard.authorize_start(project, owner).await?;
        let operations = self.operations.clone();
        let writer = self.writer.clone();
        let guard = self.guard.clone();
        self.scheduler
            .start_for_classified(owner, project, wait, move || async move {
                let _writer = writer;
                let _guard = entry.operation.lock().await;
                if entry.command_fenced.load(Ordering::SeqCst)
                    || entry.epoch.load(Ordering::SeqCst) != epoch
                {
                    return Err(OperationError::Failed);
                }
                if entry.lifecycle.snapshot().map_err(|_| ())?.runtime == Runtime::Unknown {
                    return Err(OperationError::Failed);
                }
                guard
                    .authorize_start(project, owner)
                    .await
                    .map_err(|_| ())?;
                let inspection = entry.inspection.write().await;
                // Reinspect immediately before starting. Identity/drift errors close
                // admissions; a stale local Running value must never grant a lease.
                entry
                    .lifecycle
                    .reconcile(Observed::Unknown)
                    .map_err(|_| ())?;
                let before = observe(operations.inspect(project, owner).await);
                let observed = before.unwrap_or(Observed::Unknown);
                entry.lifecycle.reconcile(observed).map_err(|_| ())?;
                if observed == Observed::Unknown {
                    return Err(OperationError::Failed);
                }
                let ticket = match entry.lifecycle.begin_wake() {
                    Ok(ticket) => ticket,
                    Err(LifecycleError::AlreadyRunning) => return Ok(()),
                    Err(_) => return Err(OperationError::Failed),
                };
                let transition = Transition {
                    lifecycle: entry.lifecycle.clone(),
                    ticket: Some(ticket),
                };
                drop(inspection);
                if guard.authorize_start(project, owner).await.is_err() {
                    // This operation has not touched Docker; the verified
                    // stopped state remains known even when admission fails.
                    transition.finish(Observed::Stopped).map_err(|_| ())?;
                    return Err(OperationError::Failed);
                }
                let enabled = {
                    let _intent = entry.intent_gate.lock().map_err(|_| ())?;
                    !entry.command_fenced.load(Ordering::SeqCst)
                        && entry.epoch.load(Ordering::SeqCst) == epoch
                        && entry.lifecycle.snapshot().map_err(|_| ())?.desired == Desired::Enabled
                };
                if !enabled {
                    transition.finish(Observed::Stopped).map_err(|_| ())?;
                    return Err(OperationError::Failed);
                }
                // A transport error may mean Docker accepted the mutation. Do not
                // release the transition or retry without a later verified reconcile.
                if let Err(error) = operations.start(project).await {
                    if matches!(error, ControlError::ResourceDenied | ControlError::Busy) {
                        transition.finish(Observed::Stopped).map_err(|_| ())?;
                    }
                    return Err(match error {
                        ControlError::ResourceDenied => OperationError::AdmissionDenied,
                        ControlError::Busy => OperationError::Busy,
                        _ => OperationError::Failed,
                    });
                }
                let after = observe(operations.inspect(project, owner).await).map_err(|_| ())?;
                match transition.finish(after).map_err(|_| ())? {
                    Next::Ready => Ok(()),
                    _ => Err(OperationError::Failed),
                }
            })
            .await
            .map_err(map_queue)
    }

    /// Immediately disables new leases/wakes. Existing leases drain first.
    /// Admitted stop survives caller disconnect. Bounded stop workers prevent
    /// unlimited detached operations; Busy preserves the stopped intent.
    pub async fn stop(&self, owner: Uuid, project: Uuid) -> Result<(), ControlError> {
        use std::sync::atomic::Ordering;
        let entry = self.project(owner, project).await?;
        {
            // This short gate makes a stop atomic against the final enable
            // check after an awaited database response. It never spans await.
            let _intent = entry
                .intent_gate
                .lock()
                .map_err(|_| ControlError::InvalidState)?;
            entry.lifecycle.manual_stop().map_err(map_lifecycle)?;
            entry
                .epoch
                .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_add(1))
                .map_err(|_| ControlError::InvalidState)?;
        }
        self.finish_manual_stop(entry, owner, project, false).await
    }

    /// Retry an already requested manual stop after leases drain. It must not
    /// call manual_stop again: a newer enable must remain authoritative.
    pub(crate) async fn drain_manual_stop(
        &self,
        owner: Uuid,
        project: Uuid,
    ) -> Result<(), ControlError> {
        let entry = self.project(owner, project).await?;
        self.finish_manual_stop(entry, owner, project, true).await
    }

    async fn finish_manual_stop(
        &self,
        entry: Arc<Project>,
        owner: Uuid,
        project: Uuid,
        respect_command_fence: bool,
    ) -> Result<(), ControlError> {
        let slot = self
            .stop_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| ControlError::Busy)?;
        let operations = self.operations.clone();
        let writer = self.writer.clone();
        tokio::spawn(async move {
            let _writer = writer;
            let _slot = slot;
            let _guard = entry.operation.lock().await;
            let ticket = {
                let _intent = entry
                    .intent_gate
                    .lock()
                    .map_err(|_| ControlError::InvalidState)?;
                if respect_command_fence
                    && entry
                        .command_fenced
                        .load(std::sync::atomic::Ordering::SeqCst)
                {
                    return Err(ControlError::CommandFenced);
                }
                match entry.lifecycle.begin_manual_stop() {
                    Ok(ticket) => ticket,
                    Err(LifecycleError::NotRunning) => return Ok(()),
                    Err(error) => return Err(map_lifecycle(error)),
                }
            };
            let transition = Transition {
                lifecycle: entry.lifecycle.clone(),
                ticket: Some(ticket),
            };
            // Validate identity once more before the privileged mutation.
            observe(operations.inspect(project, owner).await)?;
            if let Err(error) = operations.stop(project).await {
                if error == ControlError::ActiveLeases {
                    transition.finish(Observed::Running)?;
                }
                return Err(error);
            }
            let after = observe(operations.inspect(project, owner).await)?;
            match transition.finish(after)? {
                Next::ManualStopped => Ok(()),
                _ => Err(ControlError::InvalidState),
            }
        })
        .await
        .map_err(|_| ControlError::OperationPanicked)?
    }

    /// Attempt automatic sleep after ten minutes without any live lease.
    /// The optional periodic supervisor calls this operation; it is not started
    /// by the executable. Unlike manual stop this preserves the Enabled intent.
    pub async fn idle_stop(&self, owner: Uuid, project: Uuid) -> Result<(), ControlError> {
        self.idle_stop_after(owner, project, Duration::from_secs(600))
            .await
    }

    async fn idle_stop_after(
        &self,
        owner: Uuid,
        project: Uuid,
        idle_for: Duration,
    ) -> Result<(), ControlError> {
        self.idle_stop_at(owner, project, idle_for, std::time::Instant::now())
            .await
    }

    pub(crate) async fn stop_candidate_at(
        &self,
        owner: Uuid,
        project: Uuid,
        idle_for: Duration,
        now: std::time::Instant,
    ) -> Result<Option<StopReason>, ControlError> {
        let entry = self.project(owner, project).await?;
        if entry
            .command_fenced
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err(ControlError::CommandFenced);
        }
        let state = entry.lifecycle.snapshot().map_err(map_lifecycle)?;
        if state.runtime != Runtime::Running
            || [state.http, state.terminal, state.sftp, state.background]
                .iter()
                .any(|n| *n > 0)
        {
            return Ok(None);
        }
        if state.desired == Desired::ManualStopped {
            return Ok(Some(StopReason::ManualDrain));
        }
        Ok(entry
            .lifecycle
            .idle_ready(idle_for, now)
            .map_err(map_lifecycle)?
            .then_some(StopReason::Idle))
    }

    pub(crate) async fn idle_stop_at(
        &self,
        owner: Uuid,
        project: Uuid,
        idle_for: Duration,
        now: std::time::Instant,
    ) -> Result<(), ControlError> {
        let entry = self.project(owner, project).await?;
        if entry
            .command_fenced
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err(ControlError::CommandFenced);
        }
        // Avoid spawning a task for manual/stopped/unknown/active projects.
        // This is advisory only; the worker rechecks after acquiring its lock.
        let snapshot = entry.lifecycle.snapshot().map_err(map_lifecycle)?;
        if snapshot.desired != Desired::Enabled {
            return Err(ControlError::Disabled);
        }
        if snapshot.runtime == Runtime::Unknown {
            return Err(ControlError::NeedsReconcile);
        }
        if [
            snapshot.http,
            snapshot.terminal,
            snapshot.sftp,
            snapshot.background,
        ]
        .iter()
        .any(|count| *count > 0)
        {
            return Err(ControlError::ActiveLeases);
        }
        if !entry
            .lifecycle
            .idle_ready(idle_for, now)
            .map_err(map_lifecycle)?
        {
            return Err(ControlError::IdleTooSoon);
        }
        let slot = self
            .stop_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| ControlError::Busy)?;
        let operations = self.operations.clone();
        let writer = self.writer.clone();
        tokio::spawn(async move {
            let _writer = writer;
            let _slot = slot;
            let _guard = entry.operation.lock().await;
            let ticket = {
                let _intent = entry
                    .intent_gate
                    .lock()
                    .map_err(|_| ControlError::InvalidState)?;
                if entry
                    .command_fenced
                    .load(std::sync::atomic::Ordering::SeqCst)
                {
                    return Err(ControlError::CommandFenced);
                }
                entry
                    .lifecycle
                    .begin_idle_stop(idle_for, now)
                    .map_err(map_lifecycle)?
            };
            let transition = Transition {
                lifecycle: entry.lifecycle.clone(),
                ticket: Some(ticket),
            };
            observe(operations.inspect(project, owner).await)?;
            if let Err(error) = operations.stop(project).await {
                if error == ControlError::ActiveLeases {
                    transition.finish(Observed::Running)?;
                }
                return Err(error);
            }
            let after = observe(operations.inspect(project, owner).await)?;
            match transition.finish(after)? {
                Next::Sleeping | Next::ManualStopped => Ok(()),
                _ => Err(ControlError::InvalidState),
            }
        })
        .await
        .map_err(|_| ControlError::OperationPanicked)?
    }
}

fn observe(value: Result<ProjectState, ControlError>) -> Result<Observed, ControlError> {
    let value = value?;
    match (value.running, value.status.as_str()) {
        (true, "running") => Ok(Observed::Running),
        (false, "created" | "exited") => Ok(Observed::Stopped),
        _ => Err(ControlError::InvalidState),
    }
}
fn map_lifecycle(error: LifecycleError) -> ControlError {
    match error {
        LifecycleError::Disabled => ControlError::Disabled,
        LifecycleError::ActiveLeases => ControlError::ActiveLeases,
        LifecycleError::NeedsReconcile => ControlError::NeedsReconcile,
        LifecycleError::IdleTooSoon => ControlError::IdleTooSoon,
        _ => ControlError::InvalidState,
    }
}
fn map_queue(error: StartError) -> ControlError {
    match error {
        StartError::QueueFull => ControlError::QueueFull,
        StartError::QueueTimeout => ControlError::QueueTimeout,
        StartError::WaitTimeout => ControlError::WaitTimeout,
        StartError::OwnerConflict => ControlError::OwnerConflict,
        StartError::OperationFailed => ControlError::OperationFailed,
        StartError::AdmissionDenied => ControlError::ResourceDenied,
        StartError::OperationBusy => ControlError::Busy,
        StartError::OperationPanicked => ControlError::OperationPanicked,
        StartError::SupervisorStopped => ControlError::SupervisorStopped,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mutation_transport_allows_graceful_stop_even_with_short_discovery_client() {
        let directory = tempfile::tempdir().unwrap();
        let socket = directory.path().join("docker.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let docker =
            Docker::connect_with_unix(socket.to_str().unwrap(), 5, bollard::API_DEFAULT_VERSION)
                .unwrap();
        let operations = BollardOperations::from_verified_inventory(docker, vec![]).unwrap();
        assert_eq!(operations.docker.timeout(), Duration::from_secs(20));
    }

    use std::sync::atomic::{AtomicBool, Ordering};

    #[derive(Clone)]
    struct Operations(Arc<AtomicBool>);
    struct Guard;
    impl StartGuard for Guard {
        async fn authorize_start(&self, _: Uuid, _: Uuid) -> Result<(), ControlError> {
            Ok(())
        }
    }
    impl ContainerOperations for Operations {
        async fn inspect(&self, _: Uuid, _: Uuid) -> Result<ProjectState, ControlError> {
            let running = self.0.load(Ordering::SeqCst);
            Ok(ProjectState {
                running,
                status: if running { "running" } else { "exited" }.into(),
                exit_code: 0,
            })
        }
        async fn start(&self, _: Uuid) -> Result<(), ControlError> {
            self.0.store(true, Ordering::SeqCst);
            Ok(())
        }
        async fn stop(&self, _: Uuid) -> Result<(), ControlError> {
            self.0.store(false, Ordering::SeqCst);
            Ok(())
        }
    }

    #[tokio::test]
    async fn elapsed_idle_stop_sleeps_and_next_request_can_wake() {
        use std::os::unix::fs::PermissionsExt;
        let owner = Uuid::from_u128(1);
        let project = Uuid::from_u128(2);
        let running = Arc::new(AtomicBool::new(true));
        let directory = tempfile::tempdir().unwrap();
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let writer = WriterLock::acquire(&std::fs::File::open(directory.path()).unwrap()).unwrap();
        let controller = RuntimeControl::new(
            Operations(running.clone()),
            Scheduler::new(1, 1, Duration::from_secs(1)).unwrap(),
            writer,
            Guard,
        );
        controller
            .register(owner, project, Desired::Enabled)
            .await
            .unwrap();
        controller.reconcile(owner, project).await.unwrap();
        // Only this private helper shortens the idle interval. The public API
        // always requires 600 seconds; no environment/request can reduce it.
        controller
            .idle_stop_after(owner, project, Duration::ZERO)
            .await
            .unwrap();
        assert!(!running.load(Ordering::SeqCst));
        assert_eq!(
            controller.reconcile(owner, project).await,
            Ok(Next::Sleeping)
        );
        controller
            .start(owner, project, Duration::from_secs(1))
            .await
            .unwrap();
        assert!(running.load(Ordering::SeqCst));
        let _lease = controller
            .acquire(owner, project, LeaseKind::Http)
            .await
            .unwrap();
    }
    #[tokio::test]
    async fn background_stop_waiting_for_operation_lock_rechecks_command_fence() {
        use std::{fs::File, os::unix::fs::PermissionsExt};
        for manual in [false, true] {
            let owner = Uuid::from_u128(1);
            let project = Uuid::from_u128(2);
            let running = Arc::new(AtomicBool::new(true));
            let directory = tempfile::tempdir().unwrap();
            std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700))
                .unwrap();
            let controller = RuntimeControl::new(
                Operations(running.clone()),
                Scheduler::new(1, 1, Duration::from_secs(2)).unwrap(),
                WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap(),
                Guard,
            );
            controller
                .register(owner, project, Desired::Enabled)
                .await
                .unwrap();
            controller.reconcile(owner, project).await.unwrap();
            let entry = controller.project(owner, project).await.unwrap();
            if manual {
                entry.lifecycle.manual_stop().unwrap();
            }
            let held = entry.operation.lock().await;
            let task = tokio::spawn({
                let controller = controller.clone();
                async move {
                    if manual {
                        controller.drain_manual_stop(owner, project).await
                    } else {
                        controller
                            .idle_stop_after(owner, project, Duration::ZERO)
                            .await
                    }
                }
            });
            tokio::time::timeout(Duration::from_secs(2), async {
                while controller.stop_slots.available_permits() == 8 {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            controller.fence_commands(owner, project).await.unwrap();
            drop(held);
            assert_eq!(task.await.unwrap(), Err(ControlError::CommandFenced));
            assert!(running.load(Ordering::SeqCst));
            controller.unfence_commands(owner, project).await.unwrap();
            if manual {
                controller.drain_manual_stop(owner, project).await.unwrap();
            } else {
                controller
                    .idle_stop_after(owner, project, Duration::ZERO)
                    .await
                    .unwrap();
            }
            assert!(!running.load(Ordering::SeqCst));
        }
    }
}
