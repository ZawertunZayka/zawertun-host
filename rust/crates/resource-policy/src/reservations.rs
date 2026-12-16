//! Atomic in-process admission for a single privileged runtime manager.
//!
//! Reservations survive caller cancellation: they are never released by Drop.
//! All starts/stops must use the same manager. Reconcile all managed Docker
//! containers before enabling admissions, and verify stopped state before
//! release. This is a conservative prototype, not a distributed lock.
use crate::{cgroups::CgroupSnapshot, DecisionError, MetricError, Policy, Snapshot};
use std::{collections::HashMap, path::Path, sync::Mutex};

pub type ProjectId = [u8; 16];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    Project,
    Sftp,
    Net2FtpApp,
    Net2FtpGateway,
    Net2FtpSftp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ResourceId {
    pub project: ProjectId,
    pub kind: Kind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Request {
    pub resource: ResourceId,
    pub memory_bytes: u64,
    pub cpu_millis: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Token {
    resource: ResourceId,
    generation: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Pending,
    Running,
}
#[derive(Clone, Copy, Debug)]
struct Entry {
    request: Request,
    generation: u64,
    phase: Phase,
}
struct State {
    entries: HashMap<ResourceId, Entry>,
    next: u64,
    reconciled: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    NotReconciled,
    AlreadyReconciled,
    DuplicateResource,
    ProjectLimit,
    InvalidRequest,
    CapacityOverflow,
    StaleToken,
    StillRunning,
    StateUnavailable,
    LockPoisoned,
    Metrics(MetricError),
    Policy(DecisionError),
    CgroupMemory,
    CpuBudget,
}

/// The two snapshots are read under the ledger lock immediately before admission.
#[derive(Clone, Copy, Debug)]
pub struct Observation {
    pub host: Snapshot,
    pub cgroup: CgroupSnapshot,
}
impl Observation {
    /// Gather a fresh host snapshot and effective limits for the trusted
    /// common cgroup ancestor of the managed workload containers.
    pub fn read(cgroup_root: &Path, workload_scope: &Path) -> Result<Self, MetricError> {
        Ok(Self {
            host: Snapshot::read()?,
            cgroup: CgroupSnapshot::read(cgroup_root, workload_scope)?,
        })
    }
}

/// Reserved limits, not measured usage. Projects and companions include pending starts.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ReservationSummary {
    pub projects: usize,
    pub companions: usize,
    pub pending: usize,
    pub memory_bytes: u64,
    pub pending_memory_bytes: u64,
    pub cpu_millis: u64,
}

impl ReservationSummary {
    fn include(&mut self, request: Request, phase: Phase) -> Result<(), Error> {
        if request.resource.kind == Kind::Project {
            self.projects += 1;
        } else {
            self.companions += 1;
        }
        self.memory_bytes = self
            .memory_bytes
            .checked_add(request.memory_bytes)
            .ok_or(Error::CapacityOverflow)?;
        self.cpu_millis = self
            .cpu_millis
            .checked_add(request.cpu_millis)
            .ok_or(Error::CapacityOverflow)?;
        if phase == Phase::Pending {
            self.pending += 1;
            self.pending_memory_bytes = self
                .pending_memory_bytes
                .checked_add(request.memory_bytes)
                .ok_or(Error::CapacityOverflow)?;
        }
        Ok(())
    }
}

impl State {
    fn summary(&self) -> Result<ReservationSummary, Error> {
        if !self.reconciled {
            return Err(Error::NotReconciled);
        }
        let mut totals = ReservationSummary::default();
        for entry in self.entries.values() {
            totals.include(entry.request, entry.phase)?;
        }
        Ok(totals)
    }
}

pub struct Ledger {
    policy: Policy,
    max_projects: usize,
    cpu_overcommit_percent: u32,
    state: Mutex<State>,
}
impl Ledger {
    pub fn summary(&self) -> Result<ReservationSummary, Error> {
        self.state
            .lock()
            .map_err(|_| Error::LockPoisoned)?
            .summary()
    }

    /// `cpu_overcommit_percent` is an explicit aggregate CPU-quota ceiling.
    /// Container quotas are maximums, not guaranteed sustained CPU throughput.
    pub fn new(
        policy: Policy,
        max_projects: usize,
        cpu_overcommit_percent: u32,
    ) -> Result<Self, Error> {
        if max_projects == 0
            || max_projects > 10000
            || !(1..=10000).contains(&cpu_overcommit_percent)
        {
            return Err(Error::InvalidRequest);
        }
        Ok(Self {
            policy,
            max_projects,
            cpu_overcommit_percent,
            state: Mutex::new(State {
                entries: HashMap::new(),
                next: 1,
                reconciled: false,
            }),
        })
    }
    /// Install a complete, verified inventory of running managed containers.
    /// Must be called exactly once before admissions, even if inventory is empty.
    /// If inventory exceeds limits it is still recorded, and new starts are denied.
    pub fn reconcile(&self, running: &[Request]) -> Result<Vec<Token>, Error> {
        let mut state = self.state.lock().map_err(|_| Error::LockPoisoned)?;
        if state.reconciled {
            return Err(Error::AlreadyReconciled);
        }
        if running.len() > 10000 {
            return Err(Error::InvalidRequest);
        }
        let mut entries = HashMap::new();
        let mut next = state.next;
        let mut tokens = Vec::with_capacity(running.len());
        for &request in running {
            if request.memory_bytes == 0 || request.cpu_millis == 0 {
                return Err(Error::InvalidRequest);
            }
            let generation = next;
            next = next.checked_add(1).ok_or(Error::CapacityOverflow)?;
            if entries
                .insert(
                    request.resource,
                    Entry {
                        request,
                        generation,
                        phase: Phase::Running,
                    },
                )
                .is_some()
            {
                return Err(Error::DuplicateResource);
            }
            tokens.push(Token {
                resource: request.resource,
                generation,
            });
        }
        state.entries = entries;
        state.next = next;
        state.reconciled = true;
        Ok(tokens)
    }
    /// `observe` must read fresh trusted host and workload cgroup metrics. It is
    /// run inside the lock; async callers should use a bounded blocking worker.
    pub fn reserve<F>(&self, request: Request, observe: F) -> Result<Token, Error>
    where
        F: FnOnce() -> Result<Observation, MetricError>,
    {
        let mut state = self.state.lock().map_err(|_| Error::LockPoisoned)?;
        if !state.reconciled {
            return Err(Error::NotReconciled);
        }
        if request.memory_bytes == 0 || request.cpu_millis == 0 {
            return Err(Error::InvalidRequest);
        }
        if state.entries.contains_key(&request.resource) {
            return Err(Error::DuplicateResource);
        }
        let mut totals = state.summary()?;
        if state.entries.len() >= 10000
            || (request.resource.kind == Kind::Project && totals.projects >= self.max_projects)
        {
            return Err(Error::ProjectLimit);
        }
        totals.include(request, Phase::Pending)?;
        let total_memory = totals.memory_bytes;
        let pending_memory = totals.pending_memory_bytes;
        let cpu = totals.cpu_millis;
        let observation = observe().map_err(Error::Metrics)?;
        self.policy
            .check(
                &observation.host,
                pending_memory,
                observation.cgroup.cpu_millis as f64 / 1000.0,
            )
            .map_err(Error::Policy)?;
        observation
            .cgroup
            .check_pressure(&self.policy)
            .map_err(Error::Policy)?;
        let aggregate_needed = self
            .policy
            .memory_reserve_bytes
            .checked_add(total_memory)
            .ok_or(Error::CapacityOverflow)?;
        let aggregate_limit = observation
            .cgroup
            .memory_limit
            .unwrap_or(u64::MAX)
            .min(observation.host.total_bytes());
        if aggregate_needed > aggregate_limit {
            return Err(Error::CgroupMemory);
        }
        let current_needed = self
            .policy
            .memory_reserve_bytes
            .checked_add(pending_memory)
            .ok_or(Error::CapacityOverflow)?;
        if observation
            .cgroup
            .memory_headroom
            .is_some_and(|available| current_needed > available)
        {
            return Err(Error::CgroupMemory);
        }
        let cpu_limit =
            (observation.cgroup.cpu_millis as u128 * self.cpu_overcommit_percent as u128) / 100;
        if cpu as u128 > cpu_limit {
            return Err(Error::CpuBudget);
        }
        let generation = state.next;
        state.next = state.next.checked_add(1).ok_or(Error::CapacityOverflow)?;
        state.entries.insert(
            request.resource,
            Entry {
                request,
                generation,
                phase: Phase::Pending,
            },
        );
        Ok(Token {
            resource: request.resource,
            generation,
        })
    }
    /// Call only after Docker confirms the expected container has started.
    pub fn mark_running(&self, token: Token) -> Result<(), Error> {
        let mut state = self.state.lock().map_err(|_| Error::LockPoisoned)?;
        let entry = state
            .entries
            .get_mut(&token.resource)
            .ok_or(Error::StaleToken)?;
        if entry.generation != token.generation {
            return Err(Error::StaleToken);
        }
        entry.phase = Phase::Running;
        Ok(())
    }
    /// Verify that the exact project container is stopped/absent while starts
    /// and stops are serialized by this manager. An error retains the reservation.
    pub fn release_if_stopped<F>(&self, token: Token, verify: F) -> Result<(), Error>
    where
        F: FnOnce(ResourceId) -> Result<bool, ()>,
    {
        let mut state = self.state.lock().map_err(|_| Error::LockPoisoned)?;
        let entry = state
            .entries
            .get(&token.resource)
            .ok_or(Error::StaleToken)?;
        if entry.generation != token.generation {
            return Err(Error::StaleToken);
        }
        if !verify(token.resource).map_err(|_| Error::StateUnavailable)? {
            return Err(Error::StillRunning);
        }
        state.entries.remove(&token.resource);
        Ok(())
    }
}
