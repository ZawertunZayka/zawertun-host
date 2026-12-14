//! Bounded, read-only startup reconstruction behind a trusted admission gate.
//!
//! This consumes independently verified PHP inventory after exclusive writer
//! handoff. It does not discover containers, attest isolation, reserve resources,
//! restore surviving sessions, persist intent, or mutate Docker. Keep legacy
//! writers and public admissions quiesced until recovery and session/lease
//! restoration both finish. PostgreSQL pages and Docker inspections are separate
//! snapshots, not a transaction; concurrent external writers invalidate this
//! protocol. Source pools must have bounded connections/acquire timeouts.
use crate::{
    control::{ContainerOperations, ControlError, RuntimeControl},
    intent::StartGuard,
    writer_lock::WriterLock,
};
use std::{collections::HashMap, future::Future, time::Duration};
use tokio::time::timeout;
use uuid::Uuid;
use zawertun_project_lifecycle::Desired as RuntimeDesired;
use zawertun_runtime_store::{Desired, Error as StoreError, Intent, IntentStore};
use zawertun_scheduler::Scheduler;

pub trait RecoverySource: Send + Sync {
    fn verify(&self, expected: &[Intent]) -> impl Future<Output = Result<(), StoreError>> + Send;
    fn page(
        &self,
        after: Uuid,
        limit: i64,
    ) -> impl Future<Output = Result<Vec<Intent>, StoreError>> + Send;
}
impl RecoverySource for IntentStore {
    async fn verify(&self, expected: &[Intent]) -> Result<(), StoreError> {
        self.verify_recovery(expected).await
    }
    async fn page(&self, after: Uuid, limit: i64) -> Result<Vec<Intent>, StoreError> {
        self.recovery_page(after, limit).await
    }
}

/// Derived from complete, independently verified managed PHP inventory.
#[derive(Clone, Copy)]
pub struct RecoveryTarget {
    pub project: Uuid,
    pub owner: Uuid,
}

#[derive(Clone, Copy)]
pub struct RecoveryConfig {
    pub page_size: usize,
    pub query_timeout: Duration,
    pub inspect_timeout: Duration,
    pub overall_timeout: Duration,
}
impl Default for RecoveryConfig {
    fn default() -> Self {
        Self {
            page_size: 100,
            query_timeout: Duration::from_secs(5),
            inspect_timeout: Duration::from_secs(5),
            overall_timeout: Duration::from_secs(300),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum RecoveryError {
    InvalidConfig,
    InvalidInventory,
    InvalidPage,
    IdentityMismatch,
    Incomplete,
    Source(StoreError),
    Control(ControlError),
    QueryTimeout,
    InspectTimeout,
    OverallTimeout,
}

/// Aggregate diagnostics only; never tenant identities or database credentials.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RecoverySummary {
    pub projects: usize,
    pub suspended: usize,
    pub running: usize,
    pub manual_stop_pending: usize,
}

/// A recovered registry is deliberately not yet a runtime controller. In-memory
/// leases do not survive a manager crash; exposing this controller immediately
/// could let a supervisor stop a container with a surviving SFTP/terminal session.
/// No Clone, Deref, or controller accessor is provided before activation.
pub struct PendingRecovery<O: ContainerOperations, G: StartGuard> {
    controller: RuntimeControl<O, G>,
    summary: RecoverySummary,
}
impl<O: ContainerOperations, G: StartGuard> PendingRecovery<O, G> {
    pub fn summary(&self) -> RecoverySummary {
        self.summary
    }

    /// Trusted startup coordinator only: independently verify old HTTP/SFTP/
    /// terminal/background/file operations are drained or disabled and complete
    /// resource/lease reconciliation before calling. This explicit gate does not
    /// attest quiescence by itself. A manager-only crash is not a host reboot.
    pub fn activate_after_quiescence(self) -> RuntimeControl<O, G> {
        self.controller
    }

    /// Same independently established quiescence requirement, but consume the
    /// raw controller directly into the durable command/admission boundary.
    /// The caller receives no clone with which to bypass its uncertainty latch.
    pub async fn activate_commands_after_quiescence<S: crate::commands::DesiredStore>(
        self,
        store: S,
        config: crate::commands::CommandConfig,
    ) -> Result<crate::commands::DurableCommands<O, G, S>, crate::commands::CommandError> {
        crate::commands::DurableCommands::new(self.controller, store, config).await
    }
}

pub struct RecoveryPlan {
    expected: HashMap<Uuid, Uuid>,
    config: RecoveryConfig,
}
impl RecoveryPlan {
    pub fn new(
        inventory: Vec<RecoveryTarget>,
        config: RecoveryConfig,
    ) -> Result<Self, RecoveryError> {
        let bounded =
            |value: Duration, maximum| !value.is_zero() && value <= Duration::from_secs(maximum);
        if !(1..=500).contains(&config.page_size)
            || !bounded(config.query_timeout, 30)
            || !bounded(config.inspect_timeout, 30)
            || !bounded(config.overall_timeout, 300)
        {
            return Err(RecoveryError::InvalidConfig);
        }
        if inventory.len() > 10000 {
            return Err(RecoveryError::InvalidInventory);
        }
        let mut expected = HashMap::with_capacity(inventory.len());
        for target in inventory {
            if target.project.is_nil()
                || target.owner.is_nil()
                || expected.insert(target.project, target.owner).is_some()
            {
                return Err(RecoveryError::InvalidInventory);
            }
        }
        Ok(Self { expected, config })
    }

    /// Returns no partially reconstructed controller. Startup performs no
    /// start/stop, including for manual-stopped or suspended running projects.
    /// A blocked account becomes locally ManualStopped without rewriting its
    /// persistent desired intent. After unban, a trusted coordinator must reload
    /// intent and explicitly enable it through a fresh authorization guard.
    pub async fn recover<O: ContainerOperations, G: StartGuard, S: RecoverySource>(
        mut self,
        operations: O,
        scheduler: Scheduler,
        writer: WriterLock,
        guard: G,
        source: S,
    ) -> Result<PendingRecovery<O, G>, RecoveryError> {
        let overall = self.config.overall_timeout;
        timeout(overall, async move {
            // Retain the writer lease while reading all pages, even before a
            // controller exists. No tenant can receive a handle during loading.
            let mut cursor = Uuid::nil();
            let mut intents = Vec::with_capacity(self.expected.len());
            loop {
                let page = timeout(
                    self.config.query_timeout,
                    source.page(cursor, self.config.page_size as i64),
                )
                .await
                .map_err(|_| RecoveryError::QueryTimeout)?
                .map_err(RecoveryError::Source)?;
                if page.len() > self.config.page_size {
                    return Err(RecoveryError::InvalidPage);
                }
                if page.is_empty() {
                    break;
                }
                for intent in page {
                    if intent.project.is_nil()
                        || intent.owner.is_nil()
                        || intent.project <= cursor
                        || intent.version.epoch.is_nil()
                        || intent.version.revision < 0
                    {
                        return Err(RecoveryError::InvalidPage);
                    }
                    if self.expected.remove(&intent.project) != Some(intent.owner) {
                        return Err(RecoveryError::IdentityMismatch);
                    }
                    cursor = intent.project;
                    intents.push(intent);
                }
            }
            if !self.expected.is_empty() {
                return Err(RecoveryError::Incomplete);
            }
            let controller = RuntimeControl::new(operations, scheduler, writer, guard);
            let mut summary = RecoverySummary {
                projects: intents.len(),
                ..RecoverySummary::default()
            };
            for intent in &intents {
                if !intent.eligible {
                    summary.suspended += 1;
                }
                let desired = if !intent.eligible {
                    RuntimeDesired::ManualStopped
                } else {
                    match intent.desired {
                        Desired::Enabled => RuntimeDesired::Enabled,
                        Desired::ManualStopped => RuntimeDesired::ManualStopped,
                    }
                };
                controller
                    .register(intent.owner, intent.project, desired)
                    .await
                    .map_err(RecoveryError::Control)?;
                let next = timeout(
                    self.config.inspect_timeout,
                    controller.reconcile(intent.owner, intent.project),
                )
                .await
                .map_err(|_| RecoveryError::InspectTimeout)?
                .map_err(RecoveryError::Control)?;
                match next {
                    zawertun_project_lifecycle::Next::Ready => summary.running += 1,
                    zawertun_project_lifecycle::Next::StopRequired => {
                        summary.running += 1;
                        summary.manual_stop_pending += 1;
                    }
                    zawertun_project_lifecycle::Next::Sleeping
                    | zawertun_project_lifecycle::Next::ManualStopped => (),
                    _ => return Err(RecoveryError::Control(ControlError::NeedsReconcile)),
                }
            }
            // The first page may be minutes old by now. Check all owners,
            // versions, intents and account restrictions in one DB snapshot.
            timeout(self.config.query_timeout, source.verify(&intents))
                .await
                .map_err(|_| RecoveryError::QueryTimeout)?
                .map_err(RecoveryError::Source)?;
            Ok(PendingRecovery {
                controller,
                summary,
            })
        })
        .await
        .map_err(|_| RecoveryError::OverallTimeout)?
    }
}
