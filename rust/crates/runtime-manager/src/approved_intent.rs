//! Bounded fresh intent admission fenced to a captured private PHP recipe.
//!
//! This guard neither writes PostgreSQL nor mutates Docker. Its caller must
//! independently verify the fleet and host, authorize the actor/owner, and hold
//! exclusive runtime ownership. A database observation is not a lock spanning
//! Docker: legacy mutators must be quiesced before any writer is activated.
use crate::{control::ControlError, intent::StartGuard};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    sync::Arc,
    time::Duration,
};
use tokio::{sync::Semaphore, time::timeout};
use uuid::Uuid;
use zawertun_runtime_store::{
    php::{ApprovedPhpRecord, PhpSnapshotError, PhpSnapshotStore},
    Desired,
};

/// Chosen by trusted assembly code, never by a tenant request. The production
/// source reads only the captured target in a bounded read-only transaction.
/// It must return zero or one target; multiple records fail closed.
/// Full-fleet verification remains a separate startup/adoption requirement.
pub trait ApprovedPhpSource: Send + Sync + 'static {
    fn load_approved(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> impl Future<Output = Result<Vec<ApprovedPhpRecord>, PhpSnapshotError>> + Send;
}
impl ApprovedPhpSource for PhpSnapshotStore {
    async fn load_approved(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> Result<Vec<ApprovedPhpRecord>, PhpSnapshotError> {
        Ok(self
            .approved_project(project, owner)
            .await?
            .into_iter()
            .collect())
    }
}

pub struct ApprovedPhpStartGuard<S: ApprovedPhpSource = PhpSnapshotStore> {
    source: S,
    captured: HashMap<Uuid, ApprovedPhpRecord>,
    slots: Arc<Semaphore>,
    deadline: Duration,
}
impl<S: ApprovedPhpSource> ApprovedPhpStartGuard<S> {
    /// Captured recipes must already have passed independent fleet verification.
    /// Validation here prevents malformed/ambiguous inputs from authorizing a
    /// start; it does not enlarge scheduler or host resource budgets.
    pub fn new(
        source: S,
        captured: Vec<ApprovedPhpRecord>,
        parallel: usize,
        deadline: Duration,
    ) -> Option<Self> {
        if captured.len() > 100
            || !(1..=64).contains(&parallel)
            || deadline.is_zero()
            || deadline > Duration::from_secs(30)
        {
            return None;
        }
        let mut projects = HashMap::new();
        let mut containers = HashSet::new();
        let mut networks = HashSet::new();
        for record in captured {
            if !valid(&record)
                || !containers.insert(record.project.container_id.clone())
                || !networks.insert(record.network_id.clone())
                || projects
                    .insert(record.project.intent.project, record)
                    .is_some()
            {
                return None;
            }
        }
        Some(Self {
            source,
            captured: projects,
            slots: Arc::new(Semaphore::new(parallel)),
            deadline,
        })
    }
}
impl<S: ApprovedPhpSource> StartGuard for ApprovedPhpStartGuard<S> {
    async fn authorize_start(&self, project: Uuid, owner: Uuid) -> Result<(), ControlError> {
        let captured = self
            .captured
            .get(&project)
            .filter(|record| record.project.intent.owner == owner)
            .ok_or(ControlError::NotFound)?;
        let _slot = self.slots.try_acquire().map_err(|_| ControlError::Busy)?;
        let fresh = timeout(self.deadline, self.source.load_approved(project, owner))
            .await
            .map_err(|_| ControlError::AuthorizationUnavailable)?
            .map_err(|_| ControlError::AuthorizationUnavailable)?;
        if fresh.len() > 1 {
            return Err(ControlError::AuthorizationUnavailable);
        }
        let mut matches = fresh
            .iter()
            .filter(|record| record.project.intent.project == project);
        let current = matches.next().ok_or(ControlError::NotFound)?;
        if matches.next().is_some() || !valid(current) {
            return Err(ControlError::AuthorizationUnavailable);
        }
        if current.project.intent.owner != owner {
            return Err(ControlError::NotFound);
        }
        if !same_recipe(captured, current) {
            return Err(ControlError::AuthorizationUnavailable);
        }
        if !current.project.intent.eligible || current.project.intent.desired != Desired::Enabled {
            return Err(ControlError::Disabled);
        }
        Ok(())
    }
}
fn same_recipe(a: &ApprovedPhpRecord, b: &ApprovedPhpRecord) -> bool {
    // Intent epoch/revision, eligibility and desired state are deliberately not
    // captured authority: fresh values are validated and evaluated separately.
    a.project.intent.project == b.project.intent.project
        && a.project.intent.owner == b.project.intent.owner
        && a.project.container_id == b.project.container_id
        && a.project.slug == b.project.slug
        && a.project.memory_mib == b.project.memory_mib
        && a.project.storage_mib == b.project.storage_mib
        && a.generation == b.generation
        && a.image_id == b.image_id
        && a.network_id == b.network_id
        && a.nano_cpus == b.nano_cpus
        && a.pids_limit == b.pids_limit
        && a.restore_mode == b.restore_mode
        && a.start_requested == b.start_requested
}
fn id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn valid(record: &ApprovedPhpRecord) -> bool {
    let project = &record.project;
    let slug = project.slug.as_bytes();
    !project.intent.project.is_nil()
        && !project.intent.owner.is_nil()
        && !project.intent.version.epoch.is_nil()
        && project.intent.version.revision >= 0
        && !record.generation.is_nil()
        && id(&project.container_id)
        && (3..=32).contains(&slug.len())
        && slug[0].is_ascii_lowercase()
        && slug[slug.len() - 1].is_ascii_alphanumeric()
        && slug
            .iter()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
        && (32..=4096).contains(&project.memory_mib)
        && project.storage_mib > 0
        && (50_000_000..=4_000_000_000).contains(&record.nano_cpus)
        && (8..=512).contains(&record.pids_limit)
        && record.image_id.strip_prefix("sha256:").is_some_and(id)
        && id(&record.network_id)
        && !(record.restore_mode && record.start_requested)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    };
    use tokio::sync::Notify;
    use zawertun_runtime_store::{php::PhpRecord, Intent, Version};
    struct Source {
        answer: Mutex<Result<Vec<ApprovedPhpRecord>, PhpSnapshotError>>,
        blocked: AtomicBool,
        entered: Notify,
    }
    impl ApprovedPhpSource for Arc<Source> {
        async fn load_approved(
            &self,
            project: Uuid,
            owner: Uuid,
        ) -> Result<Vec<ApprovedPhpRecord>, PhpSnapshotError> {
            assert_eq!(project, record().project.intent.project);
            assert_eq!(owner, record().project.intent.owner);
            self.entered.notify_one();
            if self.blocked.load(Ordering::SeqCst) {
                std::future::pending::<()>().await;
            }
            self.answer.lock().unwrap().clone()
        }
    }
    fn record() -> ApprovedPhpRecord {
        ApprovedPhpRecord {
            project: PhpRecord {
                intent: Intent {
                    project: Uuid::from_u128(1),
                    owner: Uuid::from_u128(2),
                    version: Version {
                        epoch: Uuid::from_u128(3),
                        revision: 1,
                    },
                    desired: Desired::Enabled,
                    eligible: true,
                },
                container_id: "a".repeat(64),
                slug: "fixture-php".into(),
                memory_mib: 128,
                storage_mib: 500,
            },
            generation: Uuid::from_u128(4),
            image_id: format!("sha256:{}", "b".repeat(64)),
            network_id: "c".repeat(64),
            nano_cpus: 250_000_000,
            pids_limit: 64,
            restore_mode: false,
            start_requested: true,
        }
    }
    fn source() -> Arc<Source> {
        Arc::new(Source {
            answer: Mutex::new(Ok(vec![record()])),
            blocked: AtomicBool::new(false),
            entered: Notify::new(),
        })
    }
    fn guard(source: Arc<Source>) -> ApprovedPhpStartGuard<Arc<Source>> {
        ApprovedPhpStartGuard::new(source, vec![record()], 1, Duration::from_secs(1)).unwrap()
    }
    async fn authorize(guard: &impl StartGuard) -> Result<(), ControlError> {
        guard
            .authorize_start(Uuid::from_u128(1), Uuid::from_u128(2))
            .await
    }
    #[tokio::test]
    async fn fresh_intent_can_evolve_while_recipe_stays_pinned() {
        let source = source();
        let mut captured = record();
        captured.project.intent.desired = Desired::ManualStopped;
        captured.project.intent.eligible = false;
        let guard =
            ApprovedPhpStartGuard::new(source.clone(), vec![captured], 1, Duration::from_secs(1))
                .unwrap();
        let mut fresh = record();
        fresh.project.intent.version = Version {
            epoch: Uuid::from_u128(99),
            revision: 42,
        };
        *source.answer.lock().unwrap() = Ok(vec![fresh.clone()]);
        assert_eq!(authorize(&guard).await, Ok(()));
        fresh.project.intent.desired = Desired::ManualStopped;
        *source.answer.lock().unwrap() = Ok(vec![fresh.clone()]);
        assert_eq!(authorize(&guard).await, Err(ControlError::Disabled));
        fresh.project.intent.desired = Desired::Enabled;
        fresh.project.intent.eligible = false;
        *source.answer.lock().unwrap() = Ok(vec![fresh]);
        assert_eq!(authorize(&guard).await, Err(ControlError::Disabled));
    }
    #[tokio::test]
    async fn every_captured_recipe_field_is_fenced_even_when_new_value_is_valid() {
        let source = source();
        let guard = guard(source.clone());
        let changes: &[fn(&mut ApprovedPhpRecord)] = &[
            |r| r.generation = Uuid::from_u128(99),
            |r| r.project.container_id = "d".repeat(64),
            |r| r.project.slug = "other-project".into(),
            |r| r.project.memory_mib = 64,
            |r| r.project.storage_mib = 501,
            |r| r.image_id = format!("sha256:{}", "d".repeat(64)),
            |r| r.network_id = "d".repeat(64),
            |r| r.nano_cpus = 200_000_000,
            |r| r.pids_limit = 32,
            |r| r.start_requested = false,
            |r| {
                r.restore_mode = true;
                r.start_requested = false;
            },
        ];
        for change in changes {
            let mut fresh = record();
            change(&mut fresh);
            *source.answer.lock().unwrap() = Ok(vec![fresh]);
            assert_eq!(
                authorize(&guard).await,
                Err(ControlError::AuthorizationUnavailable)
            );
        }
    }
    #[tokio::test]
    async fn missing_wrong_owner_duplicate_and_database_errors_never_allow() {
        let source = source();
        let guard = guard(source.clone());
        assert_eq!(
            guard
                .authorize_start(Uuid::from_u128(99), Uuid::from_u128(2))
                .await,
            Err(ControlError::NotFound)
        );
        assert_eq!(
            guard
                .authorize_start(Uuid::from_u128(1), Uuid::from_u128(99))
                .await,
            Err(ControlError::NotFound)
        );
        *source.answer.lock().unwrap() = Ok(vec![]);
        assert_eq!(authorize(&guard).await, Err(ControlError::NotFound));
        let mut wrong = record();
        wrong.project.intent.owner = Uuid::from_u128(99);
        *source.answer.lock().unwrap() = Ok(vec![wrong]);
        assert_eq!(authorize(&guard).await, Err(ControlError::NotFound));
        let mut unrelated = record();
        unrelated.project.intent.project = Uuid::from_u128(99);
        *source.answer.lock().unwrap() = Ok(vec![record(), unrelated]);
        assert_eq!(
            authorize(&guard).await,
            Err(ControlError::AuthorizationUnavailable)
        );
        *source.answer.lock().unwrap() = Ok(vec![record(), record()]);
        assert_eq!(
            authorize(&guard).await,
            Err(ControlError::AuthorizationUnavailable)
        );
        for error in [
            PhpSnapshotError::Database,
            PhpSnapshotError::NeedsRecovery,
            PhpSnapshotError::NeedsBootstrap,
            PhpSnapshotError::InvalidPolicy,
            PhpSnapshotError::Capacity,
            PhpSnapshotError::Changed,
            PhpSnapshotError::InvalidLimit,
        ] {
            *source.answer.lock().unwrap() = Err(error);
            assert_eq!(
                authorize(&guard).await,
                Err(ControlError::AuthorizationUnavailable)
            );
        }
    }
    #[tokio::test]
    async fn query_concurrency_and_wait_are_bounded_and_timeout_releases_slot() {
        let source = source();
        source.blocked.store(true, Ordering::SeqCst);
        let guard = Arc::new(
            ApprovedPhpStartGuard::new(
                source.clone(),
                vec![record()],
                1,
                Duration::from_millis(100),
            )
            .unwrap(),
        );
        let first = tokio::spawn({
            let guard = guard.clone();
            async move { authorize(guard.as_ref()).await }
        });
        source.entered.notified().await;
        assert_eq!(authorize(guard.as_ref()).await, Err(ControlError::Busy));
        assert_eq!(
            first.await.unwrap(),
            Err(ControlError::AuthorizationUnavailable)
        );
        source.blocked.store(false, Ordering::SeqCst);
        assert_eq!(authorize(guard.as_ref()).await, Ok(()));
    }
    #[test]
    fn constructor_rejects_malformed_or_ambiguous_capture_and_unbounded_settings() {
        for parallel in [0, 65, usize::MAX] {
            assert!(ApprovedPhpStartGuard::new(
                source(),
                vec![record()],
                parallel,
                Duration::from_secs(1)
            )
            .is_none());
        }
        for deadline in [Duration::ZERO, Duration::from_secs(31)] {
            assert!(ApprovedPhpStartGuard::new(source(), vec![record()], 1, deadline).is_none());
        }
        assert!(ApprovedPhpStartGuard::new(
            source(),
            vec![record(); 101],
            1,
            Duration::from_secs(1)
        )
        .is_none());
        assert!(ApprovedPhpStartGuard::new(
            source(),
            vec![record(), record()],
            1,
            Duration::from_secs(1)
        )
        .is_none());
        let invalid: &[fn(&mut ApprovedPhpRecord)] = &[
            |r| r.project.intent.project = Uuid::nil(),
            |r| r.project.intent.owner = Uuid::nil(),
            |r| r.project.intent.version.epoch = Uuid::nil(),
            |r| r.project.intent.version.revision = -1,
            |r| r.generation = Uuid::nil(),
            |r| r.project.container_id = "A".repeat(64),
            |r| r.project.slug = "a".into(),
            |r| r.project.slug = "bad/slug".into(),
            |r| r.project.memory_mib = 0,
            |r| r.project.storage_mib = 0,
            |r| r.image_id = "b".repeat(64),
            |r| r.network_id = "short".into(),
            |r| r.nano_cpus = 0,
            |r| r.pids_limit = 0,
            |r| r.restore_mode = true,
        ];
        for change in invalid {
            let mut bad = record();
            change(&mut bad);
            assert!(
                ApprovedPhpStartGuard::new(source(), vec![bad], 1, Duration::from_secs(1))
                    .is_none()
            );
        }
        // Distinct projects may share an owner, never a container or network.
        for keep_container in [true, false] {
            let mut second = record();
            second.project.intent.project = Uuid::from_u128(99);
            if keep_container {
                second.network_id = "d".repeat(64);
            } else {
                second.project.container_id = "d".repeat(64);
            }
            assert!(ApprovedPhpStartGuard::new(
                source(),
                vec![record(), second],
                1,
                Duration::from_secs(1)
            )
            .is_none());
        }
    }
}
