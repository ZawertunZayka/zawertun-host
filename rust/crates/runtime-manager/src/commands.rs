//! Bounded durable desired-state commands for one recovered runtime manager.
//!
//! The trusted backend authorizes actor/owner first. This is not a public API.
//! All manual desired-state writers must use this coordinator; handing out raw
//! controller clones or writing PostgreSQL independently invalidates ordering.
//! An accepted command outlives caller cancellation. An ambiguous DB commit or
//! failed local application closes this project's admissions until independent
//! DB/runtime recovery; it is never blindly retried or marked successful.
use crate::{
    control::{ContainerOperations, ControlError, RuntimeControl},
    intent::StartGuard,
    supervisor::{IdleSupervisor, IdleTarget, SupervisorConfig, SupervisorError},
};
use std::{
    collections::HashMap,
    future::Future,
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{sync::Semaphore, time::timeout};
use uuid::Uuid;
use zawertun_project_lifecycle::{Lease, LeaseKind};
use zawertun_runtime_store::{Desired, Error as StoreError, Intent, IntentStore, Version};

pub trait DesiredStore: Send + Sync + 'static {
    fn compare_set(
        &self,
        project: Uuid,
        owner: Uuid,
        actor: Uuid,
        expected: Version,
        target: Desired,
    ) -> impl Future<Output = Result<Intent, StoreError>> + Send;
}
impl DesiredStore for IntentStore {
    async fn compare_set(
        &self,
        project: Uuid,
        owner: Uuid,
        actor: Uuid,
        expected: Version,
        target: Desired,
    ) -> Result<Intent, StoreError> {
        self.set_desired(project, owner, actor, expected, target)
            .await
    }
}
#[derive(Clone, Copy)]
pub struct CommandConfig {
    pub max_in_flight: usize,
    pub persistence_timeout: Duration,
}
impl Default for CommandConfig {
    fn default() -> Self {
        Self {
            max_in_flight: 32,
            persistence_timeout: Duration::from_secs(5),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CommandError {
    InvalidConfig,
    InvalidIdentity,
    NotFound,
    Busy,
    WaitTimeout,
    NeedsRecovery,
    PersistenceTimeout,
    Persistence(StoreError),
    Local(ControlError),
    WorkerFailed,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Application {
    /// Enables future wake; does not itself start Docker.
    Enabled,
    Stopped,
    /// Durable manual stop and local admission barrier installed. Existing
    /// activity drains through the bounded supervisor, preserving newer enable.
    Draining,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommandResult {
    pub intent: Intent,
    pub application: Application,
}
const CLEAN: u8 = 0;
const APPLYING: u8 = 1;
const UNCERTAIN: u8 = 2;
struct Project {
    owner: Uuid,
    slot: Arc<Semaphore>,
    state: AtomicU8,
}
// Drop on panic/early return cannot leave an ambiguous write looking clean.
struct Applying(Arc<Project>);
impl Applying {
    fn clean(self) {
        self.0.state.store(CLEAN, Ordering::SeqCst);
    }
}
impl Drop for Applying {
    fn drop(&mut self) {
        let _ =
            self.0
                .state
                .compare_exchange(APPLYING, UNCERTAIN, Ordering::SeqCst, Ordering::SeqCst);
    }
}
struct Inner<O: ContainerOperations, G: StartGuard, S: DesiredStore> {
    controller: RuntimeControl<O, G>,
    store: S,
    projects: HashMap<Uuid, Arc<Project>>,
    slots: Arc<Semaphore>,
    config: CommandConfig,
    supervisor_attached: AtomicBool,
    activity: Arc<crate::activity::ActivityBook>,
}
pub struct DurableCommands<O: ContainerOperations, G: StartGuard, S: DesiredStore>(
    Arc<Inner<O, G, S>>,
);
impl<O: ContainerOperations, G: StartGuard, S: DesiredStore> Clone for DurableCommands<O, G, S> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}
impl<O: ContainerOperations, G: StartGuard, S: DesiredStore> DurableCommands<O, G, S> {
    /// Derives the complete owner registry from the recovered controller and
    /// refuses Unknown runtime states. No caller-selected target list is used.
    /// The caller must not retain another manual writer/controller entry point.
    pub async fn new(
        controller: RuntimeControl<O, G>,
        store: S,
        config: CommandConfig,
    ) -> Result<Self, CommandError> {
        if !(1..=128).contains(&config.max_in_flight)
            || config.persistence_timeout.is_zero()
            || config.persistence_timeout > Duration::from_secs(30)
        {
            return Err(CommandError::InvalidConfig);
        }
        let inventory = controller
            .command_targets()
            .await
            .map_err(CommandError::Local)?;
        let mut projects = HashMap::with_capacity(inventory.len());
        for (project, owner) in inventory {
            if project.is_nil()
                || owner.is_nil()
                || projects
                    .insert(
                        project,
                        Arc::new(Project {
                            owner,
                            slot: Arc::new(Semaphore::new(1)),
                            state: AtomicU8::new(CLEAN),
                        }),
                    )
                    .is_some()
            {
                return Err(CommandError::InvalidIdentity);
            }
        }
        Ok(Self(Arc::new(Inner {
            controller,
            store,
            projects,
            slots: Arc::new(Semaphore::new(config.max_in_flight)),
            config,
            supervisor_attached: AtomicBool::new(false),
            activity: Arc::new(crate::activity::ActivityBook::default()),
        })))
    }
    /// Startup only: derive the same fixed registry and expose no raw controller
    /// clone. Issued once per recovered coordinator (including across clones).
    /// A stopped/dropped supervisor is replaced through full manager recovery.
    pub fn idle_supervisor(
        &self,
        config: SupervisorConfig,
    ) -> Result<IdleSupervisor<O, G>, SupervisorError> {
        let mut inventory: Vec<_> = self
            .0
            .projects
            .iter()
            .map(|(project, entry)| IdleTarget {
                project: *project,
                owner: entry.owner,
            })
            .collect();
        inventory.sort_by_key(|target| target.project);
        let supervisor = IdleSupervisor::new(self.0.controller.clone(), inventory, config)?;
        self.0
            .supervisor_attached
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| SupervisorError::AlreadyAttached)?;
        Ok(supervisor.retain_activity_book(self.0.activity.clone()))
    }

    fn project(&self, owner: Uuid, project: Uuid) -> Result<Arc<Project>, CommandError> {
        let entry = self
            .0
            .projects
            .get(&project)
            .filter(|p| p.owner == owner)
            .cloned()
            .ok_or(CommandError::NotFound)?;
        match entry.state.load(Ordering::SeqCst) {
            CLEAN => Ok(entry),
            APPLYING => Err(CommandError::Busy),
            _ => Err(CommandError::NeedsRecovery),
        }
    }
    /// No waiting queue for manual commands: one operation per project and a
    /// fixed global bound. Caller timeout/cancellation does not free either slot.
    /// Rejected concurrent requests must reload the CAS version before retrying.
    pub async fn set_desired(
        &self,
        owner: Uuid,
        actor: Uuid,
        project: Uuid,
        expected: Version,
        target: Desired,
        wait: Duration,
    ) -> Result<CommandResult, CommandError> {
        if actor.is_nil()
            || expected.epoch.is_nil()
            || expected.revision < 0
            || wait.is_zero()
            || wait > Duration::from_secs(60)
        {
            return Err(CommandError::InvalidIdentity);
        }
        let entry = self.project(owner, project)?;
        let global = self
            .0
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| CommandError::Busy)?;
        let slot = entry
            .slot
            .clone()
            .try_acquire_owned()
            .map_err(|_| CommandError::Busy)?;
        entry
            .state
            .compare_exchange(CLEAN, APPLYING, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| CommandError::NeedsRecovery)?;
        let applying = Applying(entry);
        let inner = self.0.clone();
        let task = tokio::spawn(async move {
            let _global = global;
            let _slot = slot;
            inner
                .controller
                .fence_commands(owner, project)
                .await
                .map_err(CommandError::Local)?;
            let intent = match timeout(
                inner.config.persistence_timeout,
                inner
                    .store
                    .compare_set(project, owner, actor, expected, target),
            )
            .await
            {
                Err(_) => return Err(CommandError::PersistenceTimeout),
                Ok(Err(error)) => {
                    // Only expected CAS/account rejections leave this registry
                    // usable. Missing intents/projects, legacy drift or invalid
                    // schema/state can signal an external writer or deletion.
                    if matches!(error, StoreError::StaleVersion | StoreError::AccountBlocked) {
                        inner
                            .controller
                            .unfence_commands(owner, project)
                            .await
                            .map_err(CommandError::Local)?;
                        applying.clean();
                    }
                    return Err(CommandError::Persistence(error));
                }
                Ok(Ok(intent)) => intent,
            };
            if intent.project != project
                || intent.owner != owner
                || intent.desired != target
                || intent.version.epoch != expected.epoch
                || intent.version.revision < expected.revision
                || intent.version.revision > expected.revision.saturating_add(1)
                || (target == Desired::Enabled && !intent.eligible)
            {
                return Err(CommandError::NeedsRecovery);
            }
            let application = match target {
                Desired::Enabled => {
                    inner
                        .controller
                        .enable(owner, project)
                        .await
                        .map_err(CommandError::Local)?;
                    Application::Enabled
                }
                Desired::ManualStopped => match inner.controller.stop(owner, project).await {
                    Ok(()) => Application::Stopped,
                    Err(ControlError::ActiveLeases | ControlError::Busy) => Application::Draining,
                    Err(error) => return Err(CommandError::Local(error)),
                },
            };
            inner
                .controller
                .unfence_commands(owner, project)
                .await
                .map_err(CommandError::Local)?;
            applying.clean();
            Ok(CommandResult {
                intent,
                application,
            })
        });
        // Dropping JoinHandle detaches, never aborts. The task owns all guards,
        // controller/writer references and CAS application until completion.
        timeout(wait, task)
            .await
            .map_err(|_| CommandError::WaitTimeout)?
            .map_err(|_| CommandError::WorkerFailed)?
    }
    pub(crate) fn operations(&self) -> &O {
        self.0.controller.operations()
    }
    pub(crate) fn activity_book(&self) -> Arc<crate::activity::ActivityBook> {
        self.0.activity.clone()
    }
    pub(crate) async fn validate_activity_target(
        &self,
        owner: Uuid,
        project: Uuid,
    ) -> Result<(), CommandError> {
        self.project(owner, project)?;
        self.0
            .controller
            .admit_activity(owner, project)
            .await
            .map_err(CommandError::Local)
    }
    /// Gateway/lease admissions must use these guarded entry points; uncertain
    /// persistence cannot be resolved by guessing from local runtime state.
    pub async fn wake(
        &self,
        owner: Uuid,
        project: Uuid,
        wait: Duration,
    ) -> Result<(), CommandError> {
        self.project(owner, project)?;
        self.0
            .controller
            .start(owner, project, wait)
            .await
            .map_err(CommandError::Local)
    }
    pub async fn acquire(
        &self,
        owner: Uuid,
        project: Uuid,
        kind: LeaseKind,
    ) -> Result<Lease, CommandError> {
        self.project(owner, project)?;
        self.0
            .controller
            .acquire(owner, project, kind)
            .await
            .map_err(CommandError::Local)
    }
}
