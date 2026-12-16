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
        Arc, Weak,
    },
    time::Duration,
};
use tokio::sync::{watch, Mutex, Notify, OnceCell, Semaphore};
use tokio::time::{timeout, Instant};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartError {
    QueueFull,
    QueueTimeout,
    WaitTimeout,
    OwnerConflict,
    OperationFailed,
    AdmissionDenied,
    OperationBusy,
    OperationPanicked,
    SupervisorStopped,
}

/// Only AdmissionDenied/Busy promise the operation made no privileged mutation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OperationError {
    Failed,
    AdmissionDenied,
    Busy,
}
impl From<()> for OperationError {
    fn from(_: ()) -> Self {
        Self::Failed
    }
}
impl From<OperationError> for StartError {
    fn from(error: OperationError) -> Self {
        match error {
            OperationError::Failed => Self::OperationFailed,
            OperationError::AdmissionDenied => Self::AdmissionDenied,
            OperationError::Busy => Self::OperationBusy,
        }
    }
}
type Outcome = Result<(), StartError>;
type Receiver = watch::Receiver<Option<Outcome>>;
type Operation =
    Box<dyn FnOnce() -> Pin<Box<dyn Future<Output = Result<(), OperationError>> + Send>> + Send>;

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
    waiters: HashMap<Uuid, (Uuid, Weak<Semaphore>)>,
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
    waiters: Arc<Semaphore>,
    max_waiters: usize,
    max_project_waiters: usize,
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
        Self::new_bounded(parallel, queued, max_queue_wait, per_owner, 384, 64)
    }

    /// Bounds admitted operations independently of current caller waiters.
    /// Waiter limits apply to all callers, including duplicates joining an
    /// existing start. Values are trusted supervisor configuration, not input
    /// from a tenant request. The default constructors use 384 global / 64 per
    /// project waiters; both bounds include the first caller for an operation.
    pub fn new_bounded(
        parallel: usize,
        queued: usize,
        max_queue_wait: Duration,
        per_owner: usize,
        max_waiters: usize,
        max_project_waiters: usize,
    ) -> Option<Self> {
        let capacity = parallel.checked_add(queued)?;
        if parallel == 0
            || parallel > 64
            || capacity > 10000
            || capacity > tokio::sync::Semaphore::MAX_PERMITS
            || max_queue_wait.is_zero()
            || per_owner == 0
            || per_owner > capacity
            || !(1..=10000).contains(&max_waiters)
            || max_project_waiters == 0
            || max_project_waiters > max_waiters
        {
            return None;
        }
        Some(Self(Arc::new(Inner {
            state: Mutex::new(State {
                queue: fair::FairQueue::new(capacity, per_owner)?,
                in_flight: HashMap::new(),
                outstanding: 0,
                waiters: HashMap::new(),
            }),
            ready: Notify::new(),
            workers_started: OnceCell::new(),
            handles: AtomicUsize::new(1),
            closed: AtomicBool::new(false),
            parallel,
            capacity,
            per_owner,
            max_queue_wait,
            waiters: Arc::new(Semaphore::new(max_waiters)),
            max_waiters,
            max_project_waiters,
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
        self.start_for_classified(owner, project, wait, move || async move {
            operation().await.map_err(OperationError::from)
        })
        .await
    }

    /// Same queue, coalescing, fairness and timeout semantics as start_for, with
    /// a bounded classification shared by ALL joined callers. No opaque error
    /// strings or tenant data are retained in the queue.
    pub async fn start_for_classified<F, Fut>(
        &self,
        owner: Uuid,
        project: Uuid,
        wait: Duration,
        operation: F,
    ) -> Outcome
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), OperationError>> + Send + 'static,
    {
        // Reserve before any await, including scheduler/state-lock admission.
        // Otherwise unlimited callers could queue on the mutex before they
        // reached the global waiter check.
        let _global_waiter = self
            .0
            .waiters
            .clone()
            .try_acquire_owned()
            .map_err(|_| StartError::QueueFull)?;
        let requested = Instant::now();
        let (receiver, _project_waiter) = {
            let mut state = timeout(wait, async {
                self.start_workers().await;
                self.0.state.lock().await
            })
            .await
            .map_err(|_| StartError::QueueTimeout)?;
            // Tokio prefers a ready future when the deadline and lock become
            // ready together. Never admit new work after the caller expired.
            if requested.elapsed() >= wait {
                return Err(StartError::QueueTimeout);
            }
            // Waiter pools outlive completed operations while their callers
            // still hold permits. Keep only weak registry references, so a
            // burst over many project IDs cannot leave an unbounded cache.
            state.waiters.retain(|_, (_, pool)| pool.strong_count() > 0);
            if state
                .in_flight
                .get(&project)
                .is_some_and(|(existing_owner, _)| *existing_owner != owner)
                || state
                    .waiters
                    .get(&project)
                    .is_some_and(|(existing_owner, _)| *existing_owner != owner)
            {
                return Err(StartError::OwnerConflict);
            }
            let project_pool = state
                .waiters
                .get(&project)
                .and_then(|(_, pool)| pool.upgrade())
                .unwrap_or_else(|| {
                    let pool = Arc::new(Semaphore::new(self.0.max_project_waiters));
                    state
                        .waiters
                        .insert(project, (owner, Arc::downgrade(&pool)));
                    pool
                });
            let project_waiter = project_pool
                .try_acquire_owned()
                .map_err(|_| StartError::QueueFull)?;
            if let Some((existing_owner, receiver)) = state.in_flight.get(&project) {
                if *existing_owner != owner {
                    return Err(StartError::OwnerConflict);
                }
                (receiver.clone(), project_waiter)
            } else {
                if state.outstanding >= self.0.capacity {
                    return Err(StartError::QueueFull);
                }
                let (sender, receiver) = watch::channel(None);
                // Timeout tasks can outlive a completed job. Bind removal to
                // this queue entry, never a later wake of the same project.
                let identity = Arc::new(());
                let inserted = Instant::now();
                let job = Queued {
                    project,
                    identity: identity.clone(),
                    inserted,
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
                // A completed start must not leave a timer and its scheduler
                // reference behind until the queue deadline. Wait on the same
                // result as callers, independent of individual cancellations.
                let mut completed = receiver.clone();
                tokio::spawn(async move {
                    let remaining = inner.max_queue_wait.saturating_sub(inserted.elapsed());
                    if timeout(remaining, completed.changed()).await.is_ok() {
                        return;
                    }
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
                (receiver, project_waiter)
            }
        };
        wait_for(receiver, wait.saturating_sub(requested.elapsed())).await
    }

    /// Queue limits are surfaced for health telemetry without exposing project
    /// IDs or operation details.
    pub async fn pending(&self) -> usize {
        self.0.state.lock().await.queue.len()
    }

    pub fn per_owner_limit(&self) -> usize {
        self.0.per_owner
    }

    /// Current caller waits, not admitted operations or open gateway sockets.
    /// Permits are released by Drop on timeout/cancellation without touching
    /// worker reservations. Gateway must separately bound its HTTP connections.
    pub fn waiters(&self) -> usize {
        self.0.max_waiters - self.0.waiters.available_permits()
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
            // The factory can panic before it even returns a future.
            // Isolate both construction and polling from the worker loop.
            let operation = job.operation.expect("queued operation exists");
            match tokio::spawn(async move { operation().await }).await {
                Ok(Ok(())) => Ok(()),
                Ok(Err(error)) => Err(error.into()),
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

#[cfg(test)]
mod waiter_tests {
    use super::*;
    use std::{
        future::Future,
        task::{Context, Poll, Waker},
    };

    #[tokio::test(start_paused = true)]
    async fn admission_deadline_drops_the_waiter_without_creating_a_job() {
        let scheduler = Scheduler::new(1, 0, Duration::from_secs(30)).unwrap();
        let state = scheduler.0.state.lock().await;
        let result = timeout(
            Duration::from_secs(2),
            scheduler.start(Uuid::from_u128(1), Duration::from_secs(1), || async {
                panic!("expired admission cannot launch work")
            }),
        )
        .await;
        assert_eq!(result, Ok(Err(StartError::QueueTimeout)));
        assert_eq!(scheduler.waiters(), 0);
        assert!(state.in_flight.is_empty());
        assert_eq!(state.outstanding, 0);
    }

    #[tokio::test(start_paused = true)]
    async fn admission_and_result_share_one_caller_deadline() {
        let scheduler = Scheduler::new(1, 0, Duration::from_secs(30)).unwrap();
        let state = scheduler.0.state.lock().await;
        let (finish, done) = tokio::sync::oneshot::channel();
        let mut start = Box::pin(scheduler.start(
            Uuid::from_u128(1),
            Duration::from_secs(3),
            move || async move {
                done.await.unwrap();
                Ok(())
            },
        ));
        let before = Instant::now();
        assert!(start
            .as_mut()
            .poll(&mut Context::from_waker(Waker::noop()))
            .is_pending());
        tokio::time::advance(Duration::from_secs(2)).await;
        drop(state);
        assert_eq!(start.await, Err(StartError::WaitTimeout));
        assert!(before.elapsed() < Duration::from_secs(4));
        assert_eq!(scheduler.0.state.lock().await.outstanding, 1);
        finish.send(()).unwrap();
    }

    #[tokio::test]
    async fn global_waiter_limit_also_bounds_callers_waiting_for_state_admission() {
        let scheduler = Scheduler::new_bounded(1, 0, Duration::from_secs(5), 1, 1, 1).unwrap();
        let state = scheduler.0.state.lock().await;
        let mut first = Box::pin(scheduler.start(
            Uuid::from_u128(1),
            Duration::from_secs(5),
            || async { Ok(()) },
        ));
        let mut context = Context::from_waker(Waker::noop());
        assert!(matches!(first.as_mut().poll(&mut context), Poll::Pending));
        assert_eq!(scheduler.waiters(), 1);
        assert_eq!(
            scheduler
                .start(Uuid::from_u128(2), Duration::from_secs(1), || async {
                    Ok(())
                })
                .await,
            Err(StartError::QueueFull)
        );
        drop(first);
        assert_eq!(scheduler.waiters(), 0);
        drop(state);
        scheduler
            .start(Uuid::from_u128(2), Duration::from_secs(1), || async {
                Ok(())
            })
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn completed_operation_cannot_reset_project_bound_while_older_caller_still_waits() {
        let scheduler = Scheduler::new_bounded(1, 0, Duration::from_secs(5), 1, 4, 1).unwrap();
        let project = Uuid::from_u128(1);
        let mut first =
            Box::pin(scheduler.start(project, Duration::from_secs(5), || async { Ok(()) }));
        let mut context = Context::from_waker(Waker::noop());
        assert!(matches!(first.as_mut().poll(&mut context), Poll::Pending));
        timeout(Duration::from_secs(1), async {
            loop {
                if scheduler.0.state.lock().await.in_flight.is_empty() {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        // The operation has completed, but this caller has not polled its
        // result; it still owns the sole project waiter permit.
        assert_eq!(scheduler.waiters(), 1);
        assert_eq!(
            scheduler
                .start(project, Duration::from_secs(1), || async { Ok(()) })
                .await,
            Err(StartError::QueueFull)
        );
        drop(first);
        assert_eq!(scheduler.waiters(), 0);
        scheduler
            .start(project, Duration::from_secs(1), || async { Ok(()) })
            .await
            .unwrap();
    }
    #[tokio::test(start_paused = true)]
    async fn completed_starts_release_deadline_tasks_without_advancing_the_clock() {
        let scheduler = Scheduler::new(1, 1, Duration::from_secs(3600)).unwrap();
        let weak = Arc::downgrade(&scheduler.0);
        let before = tokio::time::Instant::now();
        for n in 1..=300 {
            scheduler
                .start(Uuid::from_u128(n), Duration::from_secs(1), || async {
                    Ok(())
                })
                .await
                .unwrap();
        }
        drop(scheduler);
        for _ in 0..32 {
            tokio::task::yield_now().await;
            if weak.upgrade().is_none() {
                break;
            }
        }
        assert_eq!(before.elapsed(), Duration::ZERO);
        assert!(
            weak.upgrade().is_none(),
            "completed jobs retained scheduler state"
        );
    }
}
