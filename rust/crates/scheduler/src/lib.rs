//! Bounded, per-project start coordination. This crate does not start Docker
//! or make resource admission decisions. Do not expose it directly to tenants.
use std::{collections::HashMap, future::Future, sync::Arc, time::Duration};
use tokio::{
    sync::{watch, Mutex, Semaphore},
    time::timeout,
};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StartError {
    QueueFull,
    QueueTimeout,
    WaitTimeout,
    OperationFailed,
    OperationPanicked,
    SupervisorStopped,
}

type Outcome = Result<(), StartError>;
type Receiver = watch::Receiver<Option<Outcome>>;

struct Inner {
    // One permit covers the entire time a request is queued OR executing.
    capacity: Arc<Semaphore>,
    workers: Arc<Semaphore>,
    in_flight: Mutex<HashMap<Uuid, Receiver>>,
    max_queue_wait: Duration,
}

#[derive(Clone)]
pub struct Scheduler(Arc<Inner>);

impl Scheduler {
    /// Total outstanding operations are bounded by `parallel + queued`.
    /// A zero queue is permitted, but at least one worker is required.
    pub fn new(parallel: usize, queued: usize, max_queue_wait: Duration) -> Option<Self> {
        let total = parallel.checked_add(queued)?;
        if parallel == 0 || total > Semaphore::MAX_PERMITS || max_queue_wait.is_zero() {
            return None;
        }
        Some(Self(Arc::new(Inner {
            capacity: Arc::new(Semaphore::new(total)),
            workers: Arc::new(Semaphore::new(parallel)),
            in_flight: Mutex::new(HashMap::new()),
            max_queue_wait,
        })))
    }

    /// Join an existing start for `project`, or submit a new one. Only the
    /// first caller's operation is used. Cancelling/timing out a caller does
    /// not cancel an admitted operation. Queued work has its own expiry.
    /// Each operation must revalidate access and resource admission at execution.
    pub async fn start<F, Fut>(&self, project: Uuid, wait: Duration, operation: F) -> Outcome
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), ()>> + Send + 'static,
    {
        let mut entries = self.0.in_flight.lock().await;
        let mut receiver = if let Some(existing) = entries.get(&project) {
            existing.clone()
        } else {
            let permit = self
                .0
                .capacity
                .clone()
                .try_acquire_owned()
                .map_err(|_| StartError::QueueFull)?;
            let (sender, receiver) = watch::channel(None);
            entries.insert(project, receiver.clone());
            let inner = self.0.clone();
            tokio::spawn(async move {
                let worker =
                    timeout(inner.max_queue_wait, inner.workers.clone().acquire_owned()).await;
                let result = match worker {
                    Ok(Ok(_worker_permit)) => {
                        // The supervisor owns both permits until the operation really ends,
                        // including if the caller disconnects, times out, or panics.
                        match tokio::spawn(async move { operation().await }).await {
                            Ok(Ok(())) => Ok(()),
                            Ok(Err(())) => Err(StartError::OperationFailed),
                            Err(_) => Err(StartError::OperationPanicked),
                        }
                    }
                    Ok(Err(_)) => Err(StartError::SupervisorStopped),
                    Err(_) => Err(StartError::QueueTimeout),
                };
                let mut entries = inner.in_flight.lock().await;
                sender.send_replace(Some(result));
                entries.remove(&project);
                drop(entries);
                drop(permit);
            });
            receiver
        };
        drop(entries);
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
}
