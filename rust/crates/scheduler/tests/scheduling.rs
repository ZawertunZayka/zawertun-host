use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{sync::oneshot, time::sleep};
use uuid::Uuid;
use zawertun_scheduler::{Scheduler, StartError};

fn id(value: u128) -> Uuid {
    Uuid::from_u128(value)
}
fn seconds(n: u64) -> Duration {
    Duration::from_secs(n)
}

#[tokio::test]
async fn rejects_invalid_configuration() {
    assert!(Scheduler::new(0, 0, seconds(1)).is_none());
    assert!(Scheduler::new(1, usize::MAX, seconds(1)).is_none());
    assert!(Scheduler::new(1, 0, Duration::ZERO).is_none());
}

#[tokio::test]
async fn duplicates_share_one_result_and_do_not_consume_queue_capacity() {
    let scheduler = Scheduler::new(1, 0, seconds(2)).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let (started_tx, started_rx) = oneshot::channel();
    let (finish_tx, finish_rx) = oneshot::channel();
    let original = {
        let scheduler = scheduler.clone();
        let calls = calls.clone();
        tokio::spawn(async move {
            scheduler
                .start(id(1), seconds(3), move || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    let _ = started_tx.send(());
                    let _ = finish_rx.await;
                    Ok(())
                })
                .await
        })
    };
    started_rx.await.unwrap();
    let mut duplicates = Vec::new();
    for _ in 0..50 {
        let scheduler = scheduler.clone();
        let calls = calls.clone();
        duplicates.push(tokio::spawn(async move {
            scheduler
                .start(id(1), seconds(3), move || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    Ok(())
                })
                .await
        }));
    }
    sleep(Duration::from_millis(30)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        scheduler
            .start(id(2), seconds(1), || async { Ok(()) })
            .await,
        Err(StartError::QueueFull)
    );
    finish_tx.send(()).unwrap();
    assert_eq!(original.await.unwrap(), Ok(()));
    for duplicate in duplicates {
        assert_eq!(duplicate.await.unwrap(), Ok(()));
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn caller_abort_and_timeout_cannot_release_running_permit() {
    let scheduler = Scheduler::new(1, 0, seconds(1)).unwrap();
    let (started_tx, started_rx) = oneshot::channel();
    let (finish_tx, finish_rx) = oneshot::channel();
    let first = {
        let s = scheduler.clone();
        tokio::spawn(async move {
            s.start(id(1), seconds(5), || async move {
                let _ = started_tx.send(());
                let _ = finish_rx.await;
                Ok(())
            })
            .await
        })
    };
    started_rx.await.unwrap();
    first.abort();
    assert_eq!(
        scheduler
            .start(id(1), Duration::from_millis(20), || async {
                panic!("duplicate must not run")
            })
            .await,
        Err(StartError::WaitTimeout)
    );
    assert_eq!(
        scheduler
            .start(id(2), seconds(1), || async { Ok(()) })
            .await,
        Err(StartError::QueueFull)
    );
    let duplicate = {
        let s = scheduler.clone();
        tokio::spawn(async move {
            s.start(id(1), seconds(1), || async {
                panic!("duplicate must not run")
            })
            .await
        })
    };
    sleep(Duration::from_millis(20)).await;
    finish_tx.send(()).unwrap();
    assert_eq!(duplicate.await.unwrap(), Ok(()));
    assert_eq!(
        scheduler
            .start(id(2), seconds(1), || async { Ok(()) })
            .await,
        Ok(())
    );
}

#[tokio::test]
async fn queued_start_expires_without_running_and_releases_capacity() {
    let scheduler = Scheduler::new(1, 1, Duration::from_millis(50)).unwrap();
    let (started_tx, started_rx) = oneshot::channel();
    let (finish_tx, finish_rx) = oneshot::channel();
    let first = {
        let s = scheduler.clone();
        tokio::spawn(async move {
            s.start(id(1), seconds(2), || async move {
                let _ = started_tx.send(());
                let _ = finish_rx.await;
                Ok(())
            })
            .await
        })
    };
    started_rx.await.unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let second = {
        let s = scheduler.clone();
        let calls = calls.clone();
        tokio::spawn(async move {
            s.start(id(2), seconds(2), move || async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(())
            })
            .await
        })
    };
    sleep(Duration::from_millis(10)).await;
    assert_eq!(
        scheduler
            .start(id(3), seconds(1), || async { Ok(()) })
            .await,
        Err(StartError::QueueFull)
    );
    assert_eq!(second.await.unwrap(), Err(StartError::QueueTimeout));
    finish_tx.send(()).unwrap();
    assert_eq!(first.await.unwrap(), Ok(()));
    sleep(Duration::from_millis(30)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert_eq!(
        scheduler
            .start(id(3), seconds(1), || async { Ok(()) })
            .await,
        Ok(())
    );
}

#[tokio::test]
async fn failed_and_panicking_operations_release_capacity_without_leaking_details() {
    let scheduler = Scheduler::new(1, 0, seconds(1)).unwrap();
    assert_eq!(
        scheduler
            .start(id(1), seconds(1), || async { Err(()) })
            .await,
        Err(StartError::OperationFailed)
    );
    assert_eq!(
        scheduler
            .start(id(1), seconds(1), || async {
                panic!("private runtime data")
            })
            .await,
        Err(StartError::OperationPanicked)
    );
    assert_eq!(
        scheduler
            .start(id(1), seconds(1), || async { Ok(()) })
            .await,
        Ok(())
    );
}
