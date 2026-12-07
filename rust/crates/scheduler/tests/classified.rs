//! All coalesced waiters must receive the same bounded failure classification.
use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::sync::{Notify, Semaphore};
use uuid::Uuid;
use zawertun_scheduler::{OperationError, Scheduler, StartError};

#[tokio::test]
async fn classified_failure_is_shared_without_duplicate_work_or_cross_owner_leak() {
    for (failure, expected) in [
        (OperationError::AdmissionDenied, StartError::AdmissionDenied),
        (OperationError::Busy, StartError::OperationBusy),
        (OperationError::Failed, StartError::OperationFailed),
    ] {
        let scheduler = Scheduler::new(1, 8, Duration::from_secs(2)).unwrap();
        let project = Uuid::from_u128(1);
        let owner = Uuid::from_u128(2);
        let entered = Arc::new(Notify::new());
        let release = Arc::new(Semaphore::new(0));
        let calls = Arc::new(AtomicUsize::new(0));
        let started = entered.notified();
        let first = {
            let scheduler = scheduler.clone();
            let entered = entered.clone();
            let release = release.clone();
            let calls = calls.clone();
            tokio::spawn(async move {
                scheduler
                    .start_for_classified(
                        owner,
                        project,
                        Duration::from_secs(2),
                        move || async move {
                            calls.fetch_add(1, Ordering::SeqCst);
                            entered.notify_one();
                            release.acquire().await.unwrap().forget();
                            Err(failure)
                        },
                    )
                    .await
            })
        };
        tokio::time::timeout(Duration::from_secs(2), started)
            .await
            .unwrap();
        assert_eq!(
            scheduler
                .start_for_classified(
                    Uuid::from_u128(3),
                    project,
                    Duration::from_secs(2),
                    || async { Ok(()) }
                )
                .await,
            Err(StartError::OwnerConflict)
        );
        let second = {
            let scheduler = scheduler.clone();
            let calls = calls.clone();
            tokio::spawn(async move {
                scheduler
                    .start_for_classified(
                        owner,
                        project,
                        Duration::from_secs(2),
                        move || async move {
                            calls.fetch_add(1, Ordering::SeqCst);
                            Ok(())
                        },
                    )
                    .await
            })
        };
        tokio::time::timeout(Duration::from_secs(2), async {
            while scheduler.waiters() < 2 {
                tokio::task::yield_now().await
            }
        })
        .await
        .unwrap();
        release.add_permits(1);
        assert_eq!(first.await.unwrap(), Err(expected));
        assert_eq!(second.await.unwrap(), Err(expected));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            scheduler
                .start_for_classified(owner, project, Duration::from_secs(2), || async { Ok(()) })
                .await,
            Ok(()),
            "a later retry must not reuse a completed denial"
        );
    }
}
#[tokio::test]
async fn legacy_unit_error_keeps_existing_result_contract() {
    let scheduler = Scheduler::new(1, 2, Duration::from_secs(2)).unwrap();
    assert_eq!(
        scheduler
            .start_for(
                Uuid::from_u128(1),
                Uuid::from_u128(2),
                Duration::from_secs(2),
                || async { Err(()) }
            )
            .await,
        Err(StartError::OperationFailed)
    );
}
