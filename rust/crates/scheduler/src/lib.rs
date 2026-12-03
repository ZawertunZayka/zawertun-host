//! Bounded, per-project start coordination and fair admission. This crate does
//! not start Docker or make resource admission decisions. Do not expose it to
//! tenants: `owner` must be the backend's authenticated owner UUID, and each
//! operation must revalidate access and resource admission immediately before
//! making any privileged change.
pub mod fair;

use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::{watch, Mutex, Notify, OnceCell};
use tokio::time::timeout;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartError {
    QueueFull,
    QueueTimeout,
    WaitTimeout,
    OwnerConflict,
    OperationFailed,
    OperationPanicked,
    SupervisorStopped,
}

type Outcome = Result<(), StartError>;
type Receiver = watch::Receiver<Option<Outcome>>;
type Operation = Box<dyn FnOnce() -> Pin<Box<dyn Future<Output = Result<(), ()>> + Send>> + Send>;

struct Queued {
    project: Uuid,
    identity: Arc<()>,
    inserted: Instant,
    operation: Option<Operation>,
    result: watch::Sender<Option<Outcome>>,
}

struct State {
    queue: fair::FairQueue<Queued>,
    in_flight: HashMap<Uuid, (Uuid, Receiver)>,
    outstanding: usize,
}

struct Inner {
    state: Mutex<State>,
    ready: Notify,
    workers_started: OnceCell<()>,
    handles: AtomicUsize,
    closed: AtomicBool,
    parallel: usize,
    capacity: usize,
    per_owner: usize,
    max_queue_wait: Duration,
}

pub struct Scheduler(Arc<Inner>);

impl Clone for Scheduler {
    fn clone(&self) -> Self {
        self.0.handles.fetch_add(1, Ordering::Relaxed);
        Self(self.0.clone())
    }
}

impl Drop for Scheduler {
    fn drop(&mut self) {
        if self.0.handles.fetch_sub(1, Ordering::AcqRel) == 1 {
            self.0.closed.store(true, Ordering::Release);
            self.0.ready.notify_one();
        }
    }
}

impl Scheduler {
    /// Bounds all admitted starts to `parallel + queued`. Each owner's pending
    /// backlog is limited to one quarter of that capacity (at least one slot);
    /// workers execute queued operations in round-robin owner order.
    pub fn new(parallel: usize, queued: usize, max_queue_wait: Duration) -> Option<Self> {
        let capacity = parallel.checked_add(queued)?;
        Self::new_fair(
            parallel,
            queued,
            max_queue_wait,
            capacity.div_ceil(4).max(1),
        )
    }

    /// Explicit fairness bound for trusted orchestration code and tests.
    pub fn new_fair(
        parallel: usize,
        queued: usize,
        max_queue_wait: Duration,
        per_owner: usize,
    ) -> Option<Self> {
        let capacity = parallel.checked_add(queued)?;
        if parallel == 0
            || capacity > tokio::sync::Semaphore::MAX_PERMITS
            || max_queue_wait.is_zero()
            || per_owner == 0
            || per_owner > capacity
        {
            return None;
        }
        Some(Self(Arc::new(Inner {
            state: Mutex::new(State {
                queue: fair::FairQueue::new(capacity, per_owner)?,
                in_flight: HashMap::new(),
                outstanding: 0,
            }),
            ready: Notify::new(),
            workers_started: OnceCell::new(),
            handles: AtomicUsize::new(1),
            closed: AtomicBool::new(false),
            parallel,
            capacity,
            per_owner,
            max_queue_wait,
        })))
    }

    async fn start_workers(&self) {
        self.0
            .workers_started
            .get_or_init(|| async {
                for _ in 0..self.0.parallel {
                    let inner = self.0.clone();
                    tokio::spawn(worker(inner));
                }
            })
            .await;
    }

    /// Backwards-compatible anonymous queue entry. Runtime integrations must
    /// use `start_for` with the authenticated project owner.
    pub async fn start<F, Fut>(&self, project: Uuid, wait: Duration, operation: F) -> Outcome
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), ()>> + Send + 'static,
    {
        self.start_for(Uuid::nil(), project, wait, operation).await
    }

    /// Join an in-flight start for the same project and owner, or enqueue one.
    /// A different owner cannot join or observe the result. Caller timeout or
    /// cancellation never cancels admitted work. The queue deadline is
    /// enforced by workers before an operation starts.
    pub async fn start_for<F, Fut>(
        &self,
        owner: Uuid,
        project: Uuid,
        wait: Duration,
        operation: F,
    ) -> Outcome
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), ()>> + Send + 'static,
    {
        self.start_workers().await;
        let receiver = {
            let mut state = self.0.state.lock().await;
            if let Some((existing_owner, receiver)) = state.in_flight.get(&project) {
                if *existing_owner != owner {
                    return Err(StartError::OwnerConflict);
                }
                receiver.clone()
            } else {
                if state.outstanding >= self.0.capacity {
                    return Err(StartError::QueueFull);
                }
                let (sender, receiver) = watch::channel(None);
                // Timeout tasks can outlive a completed job. Bind removal to
                // this queue entry, never a later wake of the same project.
                let identity = Arc::new(());
                let job = Queued {
                    project,
                    identity: identity.clone(),
                    inserted: Instant::now(),
                    operation: Some(Box::new(move || Box::pin(operation()))),
                    result: sender,
                };
                state
                    .queue
                    .push(owner, job)
                    .map_err(|_| StartError::QueueFull)?;
                state.outstanding += 1;
                state.in_flight.insert(project, (owner, receiver.clone()));
                let inner = self.0.clone();
                tokio::spawn(async move {
                    tokio::time::sleep(inner.max_queue_wait).await;
                    let mut state = inner.state.lock().await;
                    let queued = state.queue.remove(owner, |job| {
                        job.project == project && Arc::ptr_eq(&job.identity, &identity)
                    });
                    if let Some(job) = queued {
                        job.result.send_replace(Some(Err(StartError::QueueTimeout)));
                        state.in_flight.remove(&project);
                        state.outstanding = state.outstanding.saturating_sub(1);
                        drop(state);
                        inner.ready.notify_one();
                    }
                });
                self.0.ready.notify_one();
                receiver
            }
        };
        wait_for(receiver, wait).await
    }

    /// Queue limits are surfaced for health telemetry without exposing project
    /// IDs or operation details.
    pub async fn pending(&self) -> usize {
        self.0.state.lock().await.queue.len()
    }

    pub fn per_owner_limit(&self) -> usize {
        self.0.per_owner
    }
}

async fn worker(inner: Arc<Inner>) {
    loop {
        let job = loop {
            // Notify stores one wake token, so enqueue cannot race a worker's
            // transition from checking the queue to waiting on the condition.
            let ready = inner.ready.notified();
            let mut state = inner.state.lock().await;
            if inner.closed.load(Ordering::Acquire) {
                if let Some((_, job)) = state.queue.pop() {
                    job.result
                        .send_replace(Some(Err(StartError::SupervisorStopped)));
                    state.in_flight.remove(&job.project);
                    state.outstanding = state.outstanding.saturating_sub(1);
                    drop(state);
                    inner.ready.notify_one();
                    continue;
                }
                drop(state);
                inner.ready.notify_one();
                return;
            }
            if let Some((_, job)) = state.queue.pop() {
                break job;
            }
            drop(state);
            ready.await;
        };
        let result = if job.inserted.elapsed() >= inner.max_queue_wait {
            Err(StartError::QueueTimeout)
        } else {
            match tokio::spawn(job.operation.expect("queued operation exists")()).await {
                Ok(Ok(())) => Ok(()),
                Ok(Err(())) => Err(StartError::OperationFailed),
                Err(_) => Err(StartError::OperationPanicked),
            }
        };
        let mut state = inner.state.lock().await;
        job.result.send_replace(Some(result));
        state.in_flight.remove(&job.project);
        state.outstanding = state.outstanding.saturating_sub(1);
        drop(state);
        inner.ready.notify_one();
    }
}

async fn wait_for(mut receiver: Receiver, wait: Duration) -> Outcome {
    timeout(wait, async {
        loop {
            if let Some(result) = *receiver.borrow_and_update() {
                return result;
            }
            if receiver.changed().await.is_err() {
                return Err(StartError::SupervisorStopped);
            }
        }
    })
    .await
    .unwrap_or(Err(StartError::WaitTimeout))
}
