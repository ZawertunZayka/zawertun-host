//! Optional bounded idle scanning, not enabled by the runtime executable.
//!
//! The caller supplies immutable trusted PHP inventory after controller recovery
//! and exclusive Docker writer handoff. This task neither discovers projects nor
//! persists intent. A single owned loop scans a round-robin batch sequentially;
//! it never creates one task per registered project. The controller rechecks
//! leases/activity before each admitted stop. Stops already admitted survive
//! supervisor cancellation, retaining the shared writer lock and worker slot.
//! An idle candidate can be detected up to ceil(inventory/batch)*interval late,
//! plus sequential bounded stop waits. A wait timeout never releases an admitted
//! operation's resource reservation; only its confirmed stop can do that.
use crate::{
    control::{ContainerOperations, ControlError, RuntimeControl, StopReason},
    intent::StartGuard,
};
use std::{collections::HashSet, time::Duration};
use tokio::{sync::watch, time::MissedTickBehavior};
use uuid::Uuid;

#[derive(Clone, Copy)]
pub struct IdleTarget {
    pub owner: Uuid,
    pub project: Uuid,
}

#[derive(Clone, Copy)]
pub struct SupervisorConfig {
    pub interval: Duration,
    pub batch_size: usize,
    pub idle_timeout: Duration,
    pub stop_wait_timeout: Duration,
}
impl Default for SupervisorConfig {
    fn default() -> Self {
        Self {
            interval: Duration::from_secs(30),
            batch_size: 32,
            idle_timeout: Duration::from_secs(600),
            stop_wait_timeout: Duration::from_secs(30),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum SupervisorError {
    InvalidConfig,
    InvalidInventory,
    AlreadyAttached,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct SweepReport {
    pub examined: usize,
    pub eligible: usize,
    pub stopped: usize,
    pub manual_stopped: usize,
    /// Command fences and late activity vetoes, including surviving processes.
    pub deferred: usize,
    pub failed: usize,
    pub timed_out: usize,
}

pub struct IdleSupervisor<O: ContainerOperations, G: StartGuard> {
    controller: RuntimeControl<O, G>,
    inventory: Vec<IdleTarget>,
    config: SupervisorConfig,
    cursor: usize,
    activity_keepalive: Option<std::sync::Arc<crate::activity::ActivityBook>>,
}
impl<O: ContainerOperations, G: StartGuard> IdleSupervisor<O, G> {
    /// Trusted startup configuration only. No tenant may change the inventory,
    /// supply clock values. Idle timeout defaults to ten minutes and can be
    /// changed only by trusted configuration within the validated bounds.
    pub fn new(
        controller: RuntimeControl<O, G>,
        inventory: Vec<IdleTarget>,
        config: SupervisorConfig,
    ) -> Result<Self, SupervisorError> {
        if !(1..=64).contains(&config.batch_size)
            || config.interval < Duration::from_secs(1)
            || config.interval > Duration::from_secs(300)
            || config.idle_timeout < Duration::from_secs(60)
            || config.idle_timeout > Duration::from_secs(86400)
            || config.stop_wait_timeout < Duration::from_secs(1)
            || config.stop_wait_timeout > Duration::from_secs(30)
        {
            return Err(SupervisorError::InvalidConfig);
        }
        let mut projects = HashSet::with_capacity(inventory.len().min(10000));
        if inventory.len() > 10000
            || inventory.iter().any(|target| {
                target.project.is_nil() || target.owner.is_nil() || !projects.insert(target.project)
            })
        {
            return Err(SupervisorError::InvalidInventory);
        }
        Ok(Self {
            controller,
            inventory,
            config,
            cursor: 0,
            activity_keepalive: None,
        })
    }

    pub(crate) fn retain_activity_book(
        mut self,
        book: std::sync::Arc<crate::activity::ActivityBook>,
    ) -> Self {
        self.activity_keepalive = Some(book);
        self
    }

    /// One bounded batch. Exclusive &mut self prevents overlapping sweeps on
    /// this supervisor, including when driven manually instead of run().
    pub async fn sweep(&mut self) -> SweepReport {
        self.sweep_at(std::time::Instant::now()).await
    }

    async fn sweep_at(&mut self, now: std::time::Instant) -> SweepReport {
        let mut report = SweepReport::default();
        for _ in 0..self.config.batch_size.min(self.inventory.len()) {
            let target = self.inventory[self.cursor];
            // Advance before waiting: a slow/cancelled stop never monopolizes
            // the front of the inventory at the next manually driven sweep.
            self.cursor = (self.cursor + 1) % self.inventory.len();
            report.examined += 1;
            let reason = match self
                .controller
                .stop_candidate_at(target.owner, target.project, self.config.idle_timeout, now)
                .await
            {
                Ok(None) => continue,
                Err(ControlError::CommandFenced) => {
                    report.deferred += 1;
                    continue;
                }
                Err(_) => {
                    report.failed += 1;
                    continue;
                }
                Ok(Some(reason)) => {
                    report.eligible += 1;
                    reason
                }
            };
            let stop = async {
                match reason {
                    StopReason::Idle => {
                        self.controller
                            .idle_stop_at(
                                target.owner,
                                target.project,
                                self.config.idle_timeout,
                                now,
                            )
                            .await
                    }
                    StopReason::ManualDrain => {
                        self.controller
                            .drain_manual_stop(target.owner, target.project)
                            .await
                    }
                }
            };
            match tokio::time::timeout(self.config.stop_wait_timeout, stop).await {
                Ok(Ok(())) => {
                    report.stopped += 1;
                    if matches!(reason, StopReason::ManualDrain) {
                        report.manual_stopped += 1;
                    }
                }
                // A lease, stop or activity can arrive between candidate and
                // admission; normal races are skipped, not reported as errors.
                Ok(Err(ControlError::IdleTooSoon | ControlError::Disabled)) => (),
                Ok(Err(ControlError::CommandFenced | ControlError::ActiveLeases)) => {
                    report.deferred += 1
                }
                Ok(Err(_)) => report.failed += 1,
                Err(_) => report.timed_out += 1,
            }
        }
        report
    }

    /// Closed shutdown channel also stops scanning. Cancelling this future or
    /// requesting shutdown never cancels a Docker stop accepted by controller.
    /// Missed ticks are skipped; no concurrent/background sweep is accumulated.
    pub async fn run(self, shutdown: watch::Receiver<bool>) {
        self.run_with_clock(shutdown, std::time::Instant::now).await
    }

    /// Optional last-sweep telemetry. A watch channel retains one bounded report;
    /// a slow/dropped observer never blocks the controller or queues reports.
    pub async fn run_reporting(
        self,
        shutdown: watch::Receiver<bool>,
        reports: watch::Sender<SweepReport>,
    ) {
        self.drive(shutdown, std::time::Instant::now, Some(reports))
            .await
    }

    async fn run_with_clock(
        self,
        shutdown: watch::Receiver<bool>,
        clock: impl Fn() -> std::time::Instant,
    ) {
        self.drive(shutdown, clock, None).await
    }

    async fn drive(
        mut self,
        mut shutdown: watch::Receiver<bool>,
        clock: impl Fn() -> std::time::Instant,
        reports: Option<watch::Sender<SweepReport>>,
    ) {
        let mut interval = tokio::time::interval_at(
            tokio::time::Instant::now() + self.config.interval,
            self.config.interval,
        );
        interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            if *shutdown.borrow() {
                return;
            }
            tokio::select! {
                biased;
                changed = shutdown.changed() => {
                    if changed.is_err() || *shutdown.borrow() { return; }
                }
                _ = interval.tick() => {
                    tokio::select! {
                        biased;
                        _ = shutdown_requested(&mut shutdown) => return,
                        report = self.sweep_at(clock()) => {
                            if let Some(reports) = &reports { reports.send_replace(report); }
                            tracing::debug!(examined=report.examined,eligible=report.eligible,
                                stopped=report.stopped,manual_stopped=report.manual_stopped,deferred=report.deferred,failed=report.failed,timed_out=report.timed_out,
                                "runtime idle sweep completed");
                        }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "supervisor_tests.rs"]
mod tests;

async fn shutdown_requested(shutdown: &mut watch::Receiver<bool>) {
    loop {
        let requested = *shutdown.borrow();
        if requested || shutdown.changed().await.is_err() {
            return;
        }
    }
}
