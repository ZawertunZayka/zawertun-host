//! Read-only start admission against durable project intent.
//!
//! The trusted backend must authorize the user and obtain the actual owner's
//! UUID first. Check once before queueing and again immediately before Docker
//! work. This is a bounded database snapshot, not a transaction spanning Docker:
//! desired-state writes and all legacy mutators still need one supervisor.
use crate::control::ControlError;
use std::{future::Future, sync::Arc, time::Duration};
use tokio::{sync::Semaphore, time::timeout};
use uuid::Uuid;
use zawertun_runtime_store::{Desired, Error, Intent, IntentStore};

pub trait StartGuard: Send + Sync + 'static {
    fn authorize_start(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> impl Future<Output = Result<(), ControlError>> + Send;
}

/// The source is replaceable in tests, never chosen by a tenant request.
pub trait IntentSource: Send + Sync + 'static {
    fn load_intent(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> impl Future<Output = Result<Intent, Error>> + Send;
}
impl IntentSource for IntentStore {
    async fn load_intent(&self, project: Uuid, owner: Uuid) -> Result<Intent, Error> {
        self.load(project, owner).await
    }
}

pub struct IntentGuard<S: IntentSource = IntentStore> {
    source: S,
    slots: Arc<Semaphore>,
    deadline: Duration,
}
pub type PostgresStartGuard = IntentGuard<IntentStore>;

impl<S: IntentSource> IntentGuard<S> {
    /// Callers must also configure the store's PgPool with bounded connections
    /// and acquire timeout. No credentials or database URLs are logged here.
    pub fn new(source: S, parallel: usize, deadline: Duration) -> Option<Self> {
        if !(1..=64).contains(&parallel) || deadline.is_zero() || deadline > Duration::from_secs(30)
        {
            return None;
        }
        Some(Self {
            source,
            slots: Arc::new(Semaphore::new(parallel)),
            deadline,
        })
    }
}
impl<S: IntentSource> StartGuard for IntentGuard<S> {
    async fn authorize_start(&self, project: Uuid, owner: Uuid) -> Result<(), ControlError> {
        let _slot = self.slots.try_acquire().map_err(|_| ControlError::Busy)?;
        let intent = timeout(self.deadline, self.source.load_intent(project, owner))
            .await
            .map_err(|_| ControlError::AuthorizationUnavailable)?
            .map_err(|error| match error {
                Error::NotFound => ControlError::NotFound,
                _ => ControlError::AuthorizationUnavailable,
            })?;
        // Do not assume a source implementing this trait checked the identity.
        if intent.project != project || intent.owner != owner {
            return Err(ControlError::NotFound);
        }
        if !intent.eligible || intent.desired != Desired::Enabled {
            return Err(ControlError::Disabled);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    };
    use tokio::sync::Notify;
    use zawertun_runtime_store::Version;

    struct Source {
        answer: Mutex<Result<Intent, Error>>,
        blocked: AtomicBool,
        entered: Notify,
        release: Notify,
    }
    impl IntentSource for Arc<Source> {
        async fn load_intent(&self, _: Uuid, _: Uuid) -> Result<Intent, Error> {
            self.entered.notify_one();
            if self.blocked.load(Ordering::SeqCst) {
                self.release.notified().await;
            }
            *self.answer.lock().unwrap()
        }
    }
    fn project() -> Uuid {
        Uuid::from_u128(1)
    }
    fn owner() -> Uuid {
        Uuid::from_u128(2)
    }
    fn intent() -> Intent {
        Intent {
            project: project(),
            owner: owner(),
            desired: Desired::Enabled,
            version: Version {
                epoch: Uuid::from_u128(3),
                revision: 1,
            },
            eligible: true,
        }
    }
    fn source() -> Arc<Source> {
        Arc::new(Source {
            answer: Mutex::new(Ok(intent())),
            blocked: AtomicBool::new(false),
            entered: Notify::new(),
            release: Notify::new(),
        })
    }

    #[tokio::test]
    async fn only_exact_enabled_eligible_identity_is_admitted() {
        let source = source();
        let guard = IntentGuard::new(source.clone(), 1, Duration::from_secs(1)).unwrap();
        assert_eq!(guard.authorize_start(project(), owner()).await, Ok(()));
        let mut cases = vec![];
        let mut wrong = intent();
        wrong.project = Uuid::from_u128(99);
        cases.push((wrong, ControlError::NotFound));
        let mut wrong = intent();
        wrong.owner = Uuid::from_u128(99);
        cases.push((wrong, ControlError::NotFound));
        let mut stopped = intent();
        stopped.desired = Desired::ManualStopped;
        cases.push((stopped, ControlError::Disabled));
        let mut blocked = intent();
        blocked.eligible = false;
        cases.push((blocked, ControlError::Disabled));
        for (intent, expected) in cases {
            *source.answer.lock().unwrap() = Ok(intent);
            assert_eq!(
                guard.authorize_start(project(), owner()).await,
                Err(expected)
            );
        }
    }

    #[tokio::test]
    async fn database_failure_drift_and_missing_bootstrap_never_fall_back_to_allow() {
        let source = source();
        let guard = IntentGuard::new(source.clone(), 1, Duration::from_secs(1)).unwrap();
        for error in [
            Error::Database,
            Error::LegacyDrift,
            Error::NeedsBootstrap,
            Error::UnsupportedProject,
            Error::InvalidState,
        ] {
            *source.answer.lock().unwrap() = Err(error);
            assert_eq!(
                guard.authorize_start(project(), owner()).await,
                Err(ControlError::AuthorizationUnavailable)
            );
        }
        *source.answer.lock().unwrap() = Err(Error::NotFound);
        assert_eq!(
            guard.authorize_start(project(), owner()).await,
            Err(ControlError::NotFound)
        );
    }

    #[tokio::test]
    async fn rechecking_detects_manual_stop_and_account_block_after_first_check() {
        let source = source();
        let guard = IntentGuard::new(source.clone(), 1, Duration::from_secs(1)).unwrap();
        guard.authorize_start(project(), owner()).await.unwrap();
        let mut stopped = intent();
        stopped.desired = Desired::ManualStopped;
        *source.answer.lock().unwrap() = Ok(stopped);
        assert_eq!(
            guard.authorize_start(project(), owner()).await,
            Err(ControlError::Disabled)
        );
        let mut blocked = intent();
        blocked.eligible = false;
        *source.answer.lock().unwrap() = Ok(blocked);
        assert_eq!(
            guard.authorize_start(project(), owner()).await,
            Err(ControlError::Disabled)
        );
    }

    #[tokio::test]
    async fn blocked_queries_are_bounded_and_timeout_releases_admission_slot() {
        let source = source();
        source.blocked.store(true, Ordering::SeqCst);
        let guard =
            Arc::new(IntentGuard::new(source.clone(), 1, Duration::from_millis(100)).unwrap());
        let first = tokio::spawn({
            let guard = guard.clone();
            async move { guard.authorize_start(project(), owner()).await }
        });
        source.entered.notified().await;
        assert_eq!(
            guard.authorize_start(project(), owner()).await,
            Err(ControlError::Busy)
        );
        assert_eq!(
            first.await.unwrap(),
            Err(ControlError::AuthorizationUnavailable)
        );
        source.blocked.store(false, Ordering::SeqCst);
        assert_eq!(guard.authorize_start(project(), owner()).await, Ok(()));
    }

    #[test]
    fn invalid_parallelism_and_unbounded_deadlines_are_refused() {
        for parallel in [0, 65, usize::MAX] {
            assert!(IntentGuard::new(source(), parallel, Duration::from_secs(1)).is_none());
        }
        assert!(IntentGuard::new(source(), 1, Duration::ZERO).is_none());
        assert!(IntentGuard::new(source(), 1, Duration::from_secs(31)).is_none());
    }
}
