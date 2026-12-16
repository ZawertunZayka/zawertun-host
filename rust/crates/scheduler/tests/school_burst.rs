//! Admission and recovery under a synchronized classroom burst. No Docker or HTTP.
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Barrier, Semaphore};
use tokio::task::JoinSet;
use uuid::Uuid;
use zawertun_scheduler::{Scheduler, StartError};

const PROJECTS: usize = 100;
const CLIENTS_PER_SITE: usize = 3;
const SLOTS: usize = 32;
const WORKERS: usize = 2;

#[tokio::test(start_paused = true)]
async fn saturated_school_burst_coalesces_wakes_and_recovers_without_duplicate_starts() {
    let scheduler = Scheduler::new(WORKERS, SLOTS - WORKERS, Duration::from_secs(30)).unwrap();
    let starts = Arc::new([const { AtomicUsize::new(0) }; PROJECTS]);
    let running = Arc::new(AtomicUsize::new(0));
    let gate = Arc::new(Semaphore::new(0));
    let mut sites: Vec<usize> = (0..PROJECTS).collect();
    let mut admitted = Vec::new();
    while !sites.is_empty() {
        let mut tasks = JoinSet::new();
        let size = sites.len().min(SLOTS);
        let barrier = Arc::new(Barrier::new(sites.len() * CLIENTS_PER_SITE));
        for &site in &sites {
            for _ in 0..CLIENTS_PER_SITE {
                let scheduler = scheduler.clone();
                let barrier = barrier.clone();
                let gate = gate.clone();
                let starts = starts.clone();
                let running = running.clone();
                tasks.spawn(async move {
                    barrier.wait().await;
                    let result = scheduler
                        .start_for(
                            Uuid::from_u128(1000 + site as u128),
                            Uuid::from_u128(1 + site as u128),
                            Duration::from_secs(60),
                            move || async move {
                                assert_eq!(starts[site].fetch_add(1, Ordering::SeqCst), 0);
                                assert!(running.fetch_add(1, Ordering::SeqCst) < WORKERS);
                                gate.acquire().await.unwrap().forget();
                                running.fetch_sub(1, Ordering::SeqCst);
                                Ok(())
                            },
                        )
                        .await;
                    (site, result)
                });
            }
        }
        // Hold both workers until every caller has either joined or been refused.
        let mut rejected = BTreeMap::new();
        for _ in 0..(sites.len() - size) * CLIENTS_PER_SITE {
            let (site, result) = tasks.join_next().await.unwrap().unwrap();
            assert_eq!(result, Err(StartError::QueueFull));
            *rejected.entry(site).or_insert(0) += 1;
        }
        for _ in 0..1000 {
            if scheduler.waiters() == size * CLIENTS_PER_SITE
                && running.load(Ordering::SeqCst) == WORKERS
                && scheduler.pending().await == size - WORKERS
            {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(scheduler.waiters(), size * CLIENTS_PER_SITE);
        assert_eq!(running.load(Ordering::SeqCst), WORKERS);
        assert_eq!(scheduler.pending().await, size - WORKERS);
        gate.add_permits(size);
        let mut successful = BTreeMap::new();
        while let Some(task) = tasks.join_next().await {
            let (site, result) = task.unwrap();
            assert_eq!(result, Ok(()));
            assert!(!rejected.contains_key(&site));
            *successful.entry(site).or_insert(0) += 1;
        }
        assert_eq!(successful.len(), size);
        assert!(successful
            .values()
            .chain(rejected.values())
            .all(|n| *n == CLIENTS_PER_SITE));
        assert_eq!(scheduler.pending().await, 0);
        assert_eq!(scheduler.waiters(), 0);
        assert_eq!(running.load(Ordering::SeqCst), 0);
        assert_eq!(gate.available_permits(), 0);
        admitted.push(size);
        // Only the test driver retries explicitly refused projects.
        sites = rejected.into_keys().collect();
    }
    assert_eq!(admitted, [32, 32, 32, 4]);
    assert!(starts.iter().all(|n| n.load(Ordering::SeqCst) == 1));
}
