use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{
    sync::oneshot,
    time::{sleep, timeout},
};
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

#[tokio::test]
async fn starts_are_round_robin_per_owner_and_foreign_owner_cannot_join() {
    let scheduler = Scheduler::new_fair(1, 3, seconds(2), 3).unwrap();
    let owner_a = id(101);
    let owner_b = id(102);
    let (started_tx, started_rx) = oneshot::channel();
    let (release_tx, release_rx) = oneshot::channel();
    let first = {
        let scheduler = scheduler.clone();
        tokio::spawn(async move {
            scheduler
                .start_for(id(101), id(1), seconds(5), move || async move {
                    let _ = started_tx.send(());
                    let _ = release_rx.await;
                    Ok(())
                })
                .await
        })
    };
    started_rx.await.unwrap();
    assert_eq!(
        scheduler
            .start_for(owner_b, id(1), seconds(1), || async { Ok(()) })
            .await,
        Err(StartError::OwnerConflict)
    );

    let order = Arc::new(std::sync::Mutex::new(Vec::new()));
    let mut tasks = Vec::new();
    for (owner, project, marker) in [
        (owner_a, id(2), 2),
        (owner_a, id(3), 3),
        (owner_b, id(4), 4),
    ] {
        let scheduler = scheduler.clone();
        let order = order.clone();
        tasks.push(tokio::spawn(async move {
            scheduler
                .start_for(owner, project, seconds(5), move || async move {
                    order.lock().unwrap().push(marker);
                    Ok(())
                })
                .await
        }));
    }
    timeout(Duration::from_secs(1), async {
        while scheduler.pending().await != 3 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    release_tx.send(()).unwrap();
    assert_eq!(first.await.unwrap(), Ok(()));
    for task in tasks {
        assert_eq!(task.await.unwrap(), Ok(()));
    }
    assert_eq!(*order.lock().unwrap(), vec![2, 4, 3]);
}

#[tokio::test]
async fn dropping_last_handle_finishes_active_work_and_rejects_queued_work() {
    let scheduler = Scheduler::new_fair(1, 1, seconds(2), 1).unwrap();
    let (started_tx, started_rx) = oneshot::channel();
    let (release_tx, release_rx) = oneshot::channel();
    let active_finished = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let first = {
        let scheduler = scheduler.clone();
        let active_finished = active_finished.clone();
        tokio::spawn(async move {
            scheduler
                .start_for(id(1), id(1), seconds(5), move || async move {
                    let _ = started_tx.send(());
                    let _ = release_rx.await;
                    active_finished.store(true, Ordering::SeqCst);
                    Ok(())
                })
                .await
        })
    };
    started_rx.await.unwrap();
    let queued_ran = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let queued = {
        let scheduler = scheduler.clone();
        let queued_ran = queued_ran.clone();
        tokio::spawn(async move {
            scheduler
                .start_for(id(2), id(2), seconds(5), move || async move {
                    queued_ran.store(true, Ordering::SeqCst);
                    Ok(())
                })
                .await
        })
    };
    timeout(Duration::from_secs(1), async {
        while scheduler.pending().await != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    first.abort();
    queued.abort();
    let _ = first.await;
    let _ = queued.await;
    drop(scheduler);
    release_tx.send(()).unwrap();
    timeout(Duration::from_secs(1), async {
        while !active_finished.load(Ordering::SeqCst) {
            tokio::task::yield_now().await;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    })
    .await
    .unwrap();
    assert!(!queued_ran.load(Ordering::SeqCst));
}

#[tokio::test(start_paused = true)]
async fn old_deadline_cannot_remove_a_new_start_for_the_same_project() {
    let scheduler = Scheduler::new_fair(1, 2, seconds(10), 3).unwrap();
    // Job A completes before its original ten-second deadline.
    scheduler
        .start_for(id(1), id(2), seconds(30), || async { Ok(()) })
        .await
        .unwrap();
    tokio::time::advance(seconds(5)).await;
    let (started_tx, started_rx) = oneshot::channel();
    let (finish_tx, finish_rx) = oneshot::channel();
    let blocker = tokio::spawn({
        let scheduler = scheduler.clone();
        async move {
            scheduler
                .start_for(id(1), id(3), seconds(30), move || async move {
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    Ok(())
                })
                .await
        }
    });
    started_rx.await.unwrap();
    // Job B has the same owner/project as A, but expires five seconds later.
    let second = tokio::spawn({
        let scheduler = scheduler.clone();
        async move {
            scheduler
                .start_for(id(1), id(2), seconds(30), || async { Ok(()) })
                .await
        }
    });
    while scheduler.pending().await != 1 {
        tokio::task::yield_now().await;
    }
    tokio::task::yield_now().await;
    tokio::time::advance(seconds(5)).await;
    tokio::task::yield_now().await;
    assert_eq!(
        scheduler.pending().await,
        1,
        "A's old timer must not remove B"
    );
    finish_tx.send(()).unwrap();
    blocker.await.unwrap().unwrap();
    second.await.unwrap().unwrap();
}

#[tokio::test]
async fn bounded_waiter_configuration_rejects_unreasonable_limits() {
    assert!(Scheduler::new_bounded(65, 0, seconds(1), 1, 384, 64).is_none());
    assert!(Scheduler::new_bounded(1, 10000, seconds(1), 1, 384, 64).is_none());
    assert!(Scheduler::new_bounded(1, 0, seconds(1), 1, 0, 1).is_none());
    assert!(Scheduler::new_bounded(1, 0, seconds(1), 1, 10001, 1).is_none());
    assert!(Scheduler::new_bounded(1, 0, seconds(1), 1, 2, 0).is_none());
    assert!(Scheduler::new_bounded(1, 0, seconds(1), 1, 2, 3).is_none());
}

#[tokio::test]
async fn per_project_waiters_are_bounded_and_foreign_owner_cannot_take_a_slot() {
    let scheduler = Scheduler::new_bounded(1, 0, seconds(5), 1, 8, 2).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let (started_tx, started_rx) = oneshot::channel();
    let (finish_tx, finish_rx) = oneshot::channel();
    let first = tokio::spawn({
        let scheduler = scheduler.clone();
        let calls = calls.clone();
        async move {
            scheduler
                .start_for(id(1), id(1), seconds(10), move || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    Ok(())
                })
                .await
        }
    });
    started_rx.await.unwrap();
    assert_eq!(
        scheduler
            .start_for(id(2), id(1), seconds(1), || async {
                panic!("foreign owner must not run")
            })
            .await,
        Err(StartError::OwnerConflict)
    );
    assert_eq!(scheduler.waiters(), 1);
    let duplicate = tokio::spawn({
        let scheduler = scheduler.clone();
        async move {
            scheduler
                .start_for(id(1), id(1), seconds(10), || async {
                    panic!("duplicate must not run")
                })
                .await
        }
    });
    timeout(seconds(1), async {
        while scheduler.waiters() != 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        scheduler
            .start_for(id(1), id(1), seconds(1), || async {
                panic!("over-limit duplicate must not run")
            })
            .await,
        Err(StartError::QueueFull)
    );
    assert_eq!(
        scheduler
            .start_for(id(2), id(1), seconds(1), || async {
                panic!("foreign owner must not run")
            })
            .await,
        Err(StartError::OwnerConflict)
    );
    assert_eq!(scheduler.waiters(), 2);
    finish_tx.send(()).unwrap();
    first.await.unwrap().unwrap();
    duplicate.await.unwrap().unwrap();
    assert_eq!(scheduler.waiters(), 0);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn global_waiters_are_bounded_across_different_projects() {
    let scheduler = Scheduler::new_bounded(2, 1, seconds(5), 3, 2, 2).unwrap();
    let mut tasks = Vec::new();
    let mut releases = Vec::new();
    for project in [id(1), id(2)] {
        let (started_tx, started_rx) = oneshot::channel();
        let (finish_tx, finish_rx) = oneshot::channel();
        let scheduler = scheduler.clone();
        tasks.push(tokio::spawn(async move {
            scheduler
                .start_for(project, project, seconds(10), move || async move {
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    Ok(())
                })
                .await
        }));
        started_rx.await.unwrap();
        releases.push(finish_tx);
    }
    assert_eq!(scheduler.waiters(), 2);
    assert_eq!(
        scheduler
            .start_for(id(1), id(1), seconds(1), || async {
                panic!("global limit must reject duplicate")
            })
            .await,
        Err(StartError::QueueFull)
    );
    assert_eq!(
        scheduler
            .start_for(id(3), id(3), seconds(1), || async {
                panic!("global limit must reject new project")
            })
            .await,
        Err(StartError::QueueFull)
    );
    assert_eq!(
        scheduler.pending().await,
        0,
        "rejected callers must not consume the available operation queue slot"
    );
    for release in releases {
        release.send(()).unwrap();
    }
    for task in tasks {
        task.await.unwrap().unwrap();
    }
    assert_eq!(scheduler.waiters(), 0);
}

#[tokio::test]
async fn aborted_and_timed_out_waiters_release_only_wait_slots_not_admitted_work() {
    let scheduler = Scheduler::new_bounded(1, 0, seconds(5), 1, 1, 1).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let (started_tx, started_rx) = oneshot::channel();
    let (finish_tx, finish_rx) = oneshot::channel();
    let first = tokio::spawn({
        let scheduler = scheduler.clone();
        let calls = calls.clone();
        async move {
            scheduler
                .start_for(id(1), id(1), seconds(10), move || async move {
                    calls.fetch_add(1, Ordering::SeqCst);
                    started_tx.send(()).unwrap();
                    finish_rx.await.unwrap();
                    Ok(())
                })
                .await
        }
    });
    started_rx.await.unwrap();
    first.abort();
    let _ = first.await;
    assert_eq!(
        scheduler.waiters(),
        0,
        "caller abort releases its waiter permit"
    );
    assert_eq!(
        scheduler
            .start_for(id(2), id(2), seconds(1), || async {
                panic!("worker must remain occupied")
            })
            .await,
        Err(StartError::QueueFull)
    );
    assert_eq!(
        scheduler.waiters(),
        0,
        "failed operation admission must roll back waiter permits"
    );
    assert_eq!(
        scheduler
            .start_for(id(1), id(1), Duration::from_millis(10), || async {
                panic!("existing operation must be joined")
            })
            .await,
        Err(StartError::WaitTimeout)
    );
    assert_eq!(scheduler.waiters(), 0, "timeout releases its waiter permit");
    assert_eq!(
        scheduler
            .start_for(id(2), id(2), seconds(1), || async {
                panic!("timeout cannot free the active worker")
            })
            .await,
        Err(StartError::QueueFull)
    );
    let joined = tokio::spawn({
        let scheduler = scheduler.clone();
        async move {
            scheduler
                .start_for(id(1), id(1), seconds(10), || async {
                    panic!("retry must not create another start")
                })
                .await
        }
    });
    timeout(seconds(1), async {
        while scheduler.waiters() != 1 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    finish_tx.send(()).unwrap();
    joined.await.unwrap().unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(scheduler.waiters(), 0);
}

#[tokio::test(start_paused = true)]
async fn panic_before_future_creation_does_not_strand_the_worker_or_project() {
    let scheduler = Scheduler::new(1, 0, seconds(5)).unwrap();
    let result = scheduler
        .start_for_classified(
            id(1),
            id(2),
            seconds(10),
            || -> std::future::Ready<Result<(), zawertun_scheduler::OperationError>> {
                panic!("start factory failed")
            },
        )
        .await;
    assert_eq!(result, Err(StartError::OperationPanicked));
    scheduler
        .start_for(id(1), id(2), seconds(10), || async { Ok(()) })
        .await
        .unwrap();
    assert_eq!(scheduler.waiters(), 0);
}
