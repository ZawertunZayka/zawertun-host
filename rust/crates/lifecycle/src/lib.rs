//! In-process lifecycle coordination for a future, isolated PHP gateway.
//!
//! This crate does not call Docker, authorize users, persist desired state, or
//! coordinate multiple processes. A single trusted supervisor must retain a
//! transition ticket until the actual Docker operation has terminated. A
//! client timeout or disconnected HTTP request is not an operation result.
//! Restart recovery and verified Docker inspection are mandatory before use.

use std::{
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Desired {
    Enabled,
    ManualStopped,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Runtime {
    Stopped,
    Starting,
    Running,
    Stopping,
    Unknown,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LeaseKind {
    Http,
    Terminal,
    Sftp,
    Background,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Observed {
    Running,
    Stopped,
    Unknown,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Action {
    Start,
    Stop,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Next {
    Ready,
    Sleeping,
    ManualStopped,
    StopRequired,
    ReconcileRequired,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Disabled,
    NotRunning,
    AlreadyRunning,
    TransitionInProgress,
    NeedsReconcile,
    ActiveLeases,
    IdleTooSoon,
    StaleTicket,
    CounterExhausted,
    Poisoned,
}

#[derive(Clone, Debug)]
pub struct Ticket {
    project: Uuid,
    instance: Arc<()>,
    generation: u64,
    action: Action,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Snapshot {
    pub desired: Desired,
    pub runtime: Runtime,
    pub http: usize,
    pub terminal: usize,
    pub sftp: usize,
    pub background: usize,
}

struct State {
    desired: Desired,
    runtime: Runtime,
    generation: u64,
    leases: [usize; 4],
    last_activity: Instant,
}
struct Inner {
    project: Uuid,
    instance: Arc<()>,
    state: Mutex<State>,
}
#[derive(Clone)]
pub struct Lifecycle(Arc<Inner>);

/// Non-cloneable permit held for the complete lifetime of an active session.
pub struct Lease {
    inner: Arc<Inner>,
    kind: LeaseKind,
}

fn index(kind: LeaseKind) -> usize {
    match kind {
        LeaseKind::Http => 0,
        LeaseKind::Terminal => 1,
        LeaseKind::Sftp => 2,
        LeaseKind::Background => 3,
    }
}
impl Inner {
    fn lock(&self) -> Result<MutexGuard<'_, State>, Error> {
        self.state.lock().map_err(|_| Error::Poisoned)
    }
}
fn no_leases(state: &State) -> bool {
    state.leases.iter().all(|count| *count == 0)
}
fn next(state: &State) -> Next {
    match (state.desired, state.runtime) {
        (_, Runtime::Unknown) => Next::ReconcileRequired,
        (Desired::ManualStopped, Runtime::Running) => Next::StopRequired,
        (Desired::ManualStopped, Runtime::Stopped) => Next::ManualStopped,
        (Desired::Enabled, Runtime::Running) => Next::Ready,
        (Desired::Enabled, Runtime::Stopped) => Next::Sleeping,
        _ => Next::ReconcileRequired,
    }
}

impl Lifecycle {
    /// A recovered process must use Unknown until a verified container inspection.
    pub fn new(project: Uuid, desired: Desired, observed: Observed) -> Self {
        let runtime = match observed {
            Observed::Running => Runtime::Running,
            Observed::Stopped => Runtime::Stopped,
            Observed::Unknown => Runtime::Unknown,
        };
        Self(Arc::new(Inner {
            project,
            instance: Arc::new(()),
            state: Mutex::new(State {
                desired,
                runtime,
                generation: 0,
                leases: [0; 4],
                last_activity: Instant::now(),
            }),
        }))
    }
    pub fn snapshot(&self) -> Result<Snapshot, Error> {
        let state = self.0.lock()?;
        Ok(Snapshot {
            desired: state.desired,
            runtime: state.runtime,
            http: state.leases[0],
            terminal: state.leases[1],
            sftp: state.leases[2],
            background: state.leases[3],
        })
    }
    /// Prevents any new leases immediately. A currently running or starting
    /// container must be stopped by the supervisor once existing leases drain.
    pub fn manual_stop(&self) -> Result<Snapshot, Error> {
        let mut state = self.0.lock()?;
        state.desired = Desired::ManualStopped;
        Ok(Snapshot {
            desired: state.desired,
            runtime: state.runtime,
            http: state.leases[0],
            terminal: state.leases[1],
            sftp: state.leases[2],
            background: state.leases[3],
        })
    }
    /// Changes desired state only; it never starts a container by itself.
    pub fn manual_enable(&self) -> Result<Snapshot, Error> {
        let mut state = self.0.lock()?;
        state.desired = Desired::Enabled;
        Ok(Snapshot {
            desired: state.desired,
            runtime: state.runtime,
            http: state.leases[0],
            terminal: state.leases[1],
            sftp: state.leases[2],
            background: state.leases[3],
        })
    }
    pub fn acquire(&self, kind: LeaseKind) -> Result<Lease, Error> {
        let mut state = self.0.lock()?;
        if state.desired != Desired::Enabled {
            return Err(Error::Disabled);
        }
        match state.runtime {
            Runtime::Running => (),
            Runtime::Starting | Runtime::Stopping => return Err(Error::TransitionInProgress),
            Runtime::Stopped => return Err(Error::NotRunning),
            Runtime::Unknown => return Err(Error::NeedsReconcile),
        }
        let slot = &mut state.leases[index(kind)];
        *slot = slot.checked_add(1).ok_or(Error::CounterExhausted)?;
        Ok(Lease {
            inner: self.0.clone(),
            kind,
        })
    }
    fn transition(&self, state: &mut State, action: Action) -> Result<Ticket, Error> {
        let generation = state
            .generation
            .checked_add(1)
            .ok_or(Error::CounterExhausted)?;
        state.generation = generation;
        state.runtime = if action == Action::Start {
            Runtime::Starting
        } else {
            Runtime::Stopping
        };
        Ok(Ticket {
            project: self.0.project,
            instance: self.0.instance.clone(),
            generation,
            action,
        })
    }
    /// The caller must pass the ticket to the supervisor that owns the actual
    /// Docker operation. Duplicate wakes see TransitionInProgress.
    pub fn begin_wake(&self) -> Result<Ticket, Error> {
        let mut state = self.0.lock()?;
        if state.desired != Desired::Enabled {
            return Err(Error::Disabled);
        }
        match state.runtime {
            Runtime::Stopped => self.transition(&mut state, Action::Start),
            Runtime::Running => Err(Error::AlreadyRunning),
            Runtime::Starting | Runtime::Stopping => Err(Error::TransitionInProgress),
            Runtime::Unknown => Err(Error::NeedsReconcile),
        }
    }
    pub fn begin_manual_stop(&self) -> Result<Ticket, Error> {
        let mut state = self.0.lock()?;
        if state.desired != Desired::ManualStopped {
            return Err(Error::Disabled);
        }
        match state.runtime {
            Runtime::Running => (),
            Runtime::Stopped => return Err(Error::NotRunning),
            Runtime::Starting | Runtime::Stopping => return Err(Error::TransitionInProgress),
            Runtime::Unknown => return Err(Error::NeedsReconcile),
        }
        if !no_leases(&state) {
            return Err(Error::ActiveLeases);
        }
        self.transition(&mut state, Action::Stop)
    }
    pub fn begin_idle_stop(&self, idle_for: Duration, now: Instant) -> Result<Ticket, Error> {
        let mut state = self.0.lock()?;
        if state.desired != Desired::Enabled {
            return Err(Error::Disabled);
        }
        match state.runtime {
            Runtime::Running => (),
            Runtime::Stopped => return Err(Error::NotRunning),
            Runtime::Starting | Runtime::Stopping => return Err(Error::TransitionInProgress),
            Runtime::Unknown => return Err(Error::NeedsReconcile),
        }
        if !no_leases(&state) {
            return Err(Error::ActiveLeases);
        }
        if now
            .checked_duration_since(state.last_activity)
            .unwrap_or_default()
            < idle_for
        {
            return Err(Error::IdleTooSoon);
        }
        self.transition(&mut state, Action::Stop)
    }
    /// Cheap advisory scan for the idle supervisor. This does not reserve a
    /// transition: begin_idle_stop must recheck activity under its own lock.
    pub fn idle_ready(&self, idle_for: Duration, now: Instant) -> Result<bool, Error> {
        let state = self.0.lock()?;
        Ok(state.desired == Desired::Enabled
            && state.runtime == Runtime::Running
            && no_leases(&state)
            && now
                .checked_duration_since(state.last_activity)
                .unwrap_or_default()
                >= idle_for)
    }
    /// Use only after the actual operation has finished and Docker state has
    /// been verified. A timeout alone must never call this method. `Unknown`
    /// fails closed until an independently verified reconciliation.
    pub fn finish(&self, ticket: Ticket, observed: Observed) -> Result<Next, Error> {
        let mut state = self.0.lock()?;
        if ticket.project != self.0.project
            || !Arc::ptr_eq(&ticket.instance, &self.0.instance)
            || ticket.generation != state.generation
            || !matches!(
                (ticket.action, state.runtime),
                (Action::Start, Runtime::Starting) | (Action::Stop, Runtime::Stopping)
            )
        {
            return Err(Error::StaleTicket);
        }
        state.runtime = match observed {
            Observed::Running => Runtime::Running,
            Observed::Stopped => Runtime::Stopped,
            Observed::Unknown => Runtime::Unknown,
        };
        if state.runtime == Runtime::Running {
            state.last_activity = Instant::now();
        }
        Ok(next(&state))
    }
    /// Reconcile only after all previously admitted Docker operations really
    /// ended. External code must make this guarantee, including across restart.
    pub fn reconcile(&self, observed: Observed) -> Result<Next, Error> {
        let mut state = self.0.lock()?;
        if matches!(state.runtime, Runtime::Starting | Runtime::Stopping) {
            return Err(Error::TransitionInProgress);
        }
        if observed == Observed::Unknown {
            state.runtime = Runtime::Unknown;
            return Ok(Next::ReconcileRequired);
        }
        if observed == Observed::Stopped && !no_leases(&state) {
            state.runtime = Runtime::Unknown;
            return Err(Error::ActiveLeases);
        }
        state.runtime = if observed == Observed::Running {
            Runtime::Running
        } else {
            Runtime::Stopped
        };
        if state.runtime == Runtime::Running {
            state.last_activity = Instant::now();
        }
        Ok(next(&state))
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        // If the mutex is poisoned, leave the state failed closed; do not make
        // subsequent transition calls succeed by clearing poison.
        if let Ok(mut state) = self.inner.state.lock() {
            let count = &mut state.leases[index(self.kind)];
            if *count > 0 {
                *count -= 1;
            }
            state.last_activity = Instant::now();
        }
    }
}
