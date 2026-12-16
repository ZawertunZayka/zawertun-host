//! Compose verified fleet, complete resource accounting and staged recovery.
//!
//! Acquire the cooperative writer lock BEFORE discovery and keep all legacy
//! writers/restart policies disabled. This module cannot establish that handoff
//! or attest surviving session quiescence. It exposes no operations handle until
//! RecoveryPlan succeeds, and retains PendingRecovery's explicit activation gate.
use crate::{
    budget::{BudgetedOperations, InventoryError, Metrics},
    control::{BollardOperations, PinnedInventoryError},
    fleet_profile::VerifiedFleet,
    intent::StartGuard,
    recovery::{
        PendingRecovery, RecoveryConfig, RecoveryError, RecoveryPlan, RecoverySource,
        RecoveryTarget,
    },
    writer_lock::WriterLock,
};
use bollard::Docker;
use zawertun_resource_policy::reservations::Ledger;
use zawertun_scheduler::Scheduler;

#[derive(Clone, Copy)]
pub struct StartupConfig {
    pub recovery: RecoveryConfig,
    pub blocking_workers: usize,
}
impl Default for StartupConfig {
    fn default() -> Self {
        Self {
            recovery: RecoveryConfig::default(),
            blocking_workers: 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FleetSummary {
    pub projects: usize,
    pub running_projects: usize,
    pub companions: usize,
    pub running_companions: usize,
}
#[derive(Debug, PartialEq, Eq)]
pub enum StartupError {
    Pinned(PinnedInventoryError),
    Budget(InventoryError),
    Recovery(RecoveryError),
}

/// Private ownership prevents callers from accidentally omitting companion
/// reservations or registering a recovery target outside the sealed fleet.
pub struct PreparedRuntime<M: Metrics> {
    operations: BudgetedOperations<BollardOperations, M>,
    recovery: RecoveryPlan,
    writer: WriterLock,
    summary: FleetSummary,
}
impl<M: Metrics> PreparedRuntime<M> {
    /// No Docker/DB mutations or metrics reads. Existing running resources are
    /// recorded even above budget; new starts remain subject to fresh admission.
    /// Stopped companions are not charged and CANNOT be started by this manager.
    /// Starting/recreating companions requires a fresh complete inventory.
    pub fn new(
        fleet: VerifiedFleet,
        docker: Docker,
        metrics: M,
        ledger: Ledger,
        writer: WriterLock,
        config: StartupConfig,
    ) -> Result<Self, StartupError> {
        let (profiles, companions) = fleet.into_parts();
        let summary = FleetSummary {
            projects: profiles.len(),
            running_projects: profiles.iter().filter(|p| p.project.running).count(),
            companions: companions.len(),
            running_companions: companions.iter().filter(|c| c.running).count(),
        };
        let targets = profiles
            .iter()
            .map(|p| RecoveryTarget {
                project: p.project.project,
                owner: p.project.owner,
            })
            .collect();
        let projects = profiles.iter().map(|p| p.project).collect();
        let other_running = companions
            .into_iter()
            .filter(|c| c.running)
            .map(|c| c.request)
            .collect();
        let recovery =
            RecoveryPlan::new(targets, config.recovery).map_err(StartupError::Recovery)?;
        let pinned = BollardOperations::from_verified_inventory(docker, profiles)
            .map_err(StartupError::Pinned)?;
        let operations = BudgetedOperations::from_verified_inventory(
            pinned,
            metrics,
            ledger,
            projects,
            other_running,
            config.blocking_workers,
        )
        .map_err(StartupError::Budget)?;
        Ok(Self {
            operations,
            recovery,
            writer,
            summary,
        })
    }
    pub fn reservation_summary(
        &self,
    ) -> Result<zawertun_resource_policy::reservations::ReservationSummary, InventoryError> {
        self.operations.reservation_summary()
    }

    pub fn summary(&self) -> FleetSummary {
        self.summary
    }

    /// PostgreSQL ownership/desired state is checked against exactly the same
    /// fleet used by the ledger and pinned Bollard targets. Failure returns no
    /// partial controller and cannot start/stop containers. PendingRecovery
    /// continues to require independent session quiescence before activation.
    pub async fn recover<G: StartGuard, S: RecoverySource>(
        self,
        scheduler: Scheduler,
        guard: G,
        source: S,
    ) -> Result<PendingRecovery<BudgetedOperations<BollardOperations, M>, G>, RecoveryError> {
        self.recovery
            .recover(self.operations, scheduler, self.writer, guard, source)
            .await
    }
}
