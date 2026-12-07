use std::{
    sync::{Arc, Barrier},
    thread,
    time::{Duration, Instant},
};
use uuid::Uuid;
use zawertun_project_lifecycle::{Desired, Error, LeaseKind, Lifecycle, Next, Observed, Runtime};

fn project() -> Uuid {
    Uuid::parse_str("123e4567-e89b-42d3-a456-426614174000").unwrap()
}
fn lifecycle(desired: Desired, observed: Observed) -> Lifecycle {
    Lifecycle::new(project(), desired, observed)
}

#[test]
fn idle_sleep_differs_from_manual_stop_and_only_enabled_project_can_wake() {
    let machine = lifecycle(Desired::Enabled, Observed::Running);
    let stop = machine
        .begin_idle_stop(Duration::ZERO, Instant::now())
        .unwrap();
    assert_eq!(machine.snapshot().unwrap().runtime, Runtime::Stopping);
    assert_eq!(machine.finish(stop, Observed::Stopped), Ok(Next::Sleeping));
    assert_eq!(machine.snapshot().unwrap().desired, Desired::Enabled);
    let wake = machine.begin_wake().unwrap();
    assert_eq!(machine.finish(wake, Observed::Running), Ok(Next::Ready));
    machine.manual_stop().unwrap();
    assert_eq!(
        machine.acquire(LeaseKind::Http).err(),
        Some(Error::Disabled)
    );
    let stop = machine.begin_manual_stop().unwrap();
    assert_eq!(
        machine.finish(stop, Observed::Stopped),
        Ok(Next::ManualStopped)
    );
    assert_eq!(machine.begin_wake().unwrap_err(), Error::Disabled);
    machine.manual_enable().unwrap();
    let wake = machine.begin_wake().unwrap();
    assert_eq!(machine.finish(wake, Observed::Running), Ok(Next::Ready));
}

#[test]
fn every_kind_of_live_lease_prevents_sleep_and_manual_stop() {
    let machine = lifecycle(Desired::Enabled, Observed::Running);
    let http = machine.acquire(LeaseKind::Http).unwrap();
    let terminal = machine.acquire(LeaseKind::Terminal).unwrap();
    let sftp = machine.acquire(LeaseKind::Sftp).unwrap();
    let background = machine.acquire(LeaseKind::Background).unwrap();
    assert_eq!(machine.snapshot().unwrap().http, 1);
    assert_eq!(machine.snapshot().unwrap().terminal, 1);
    assert_eq!(machine.snapshot().unwrap().sftp, 1);
    assert_eq!(machine.snapshot().unwrap().background, 1);
    assert_eq!(
        machine
            .begin_idle_stop(Duration::ZERO, Instant::now())
            .unwrap_err(),
        Error::ActiveLeases
    );
    machine.manual_stop().unwrap();
    assert_eq!(
        machine.acquire(LeaseKind::Http).err(),
        Some(Error::Disabled)
    );
    assert_eq!(
        machine.begin_manual_stop().unwrap_err(),
        Error::ActiveLeases
    );
    drop(http);
    drop(terminal);
    assert_eq!(
        machine.begin_manual_stop().unwrap_err(),
        Error::ActiveLeases
    );
    drop(sftp);
    assert_eq!(
        machine.begin_manual_stop().unwrap_err(),
        Error::ActiveLeases
    );
    drop(background);
    let stop = machine.begin_manual_stop().unwrap();
    assert_eq!(
        machine.finish(stop, Observed::Stopped),
        Ok(Next::ManualStopped)
    );
}

#[test]
fn manual_stop_during_start_requires_compensating_stop_and_denies_wake_or_leases() {
    let machine = lifecycle(Desired::Enabled, Observed::Stopped);
    let start = machine.begin_wake().unwrap();
    machine.manual_stop().unwrap();
    assert_eq!(machine.begin_wake().unwrap_err(), Error::Disabled);
    assert_eq!(
        machine.begin_manual_stop().unwrap_err(),
        Error::TransitionInProgress
    );
    assert_eq!(
        machine.acquire(LeaseKind::Http).err(),
        Some(Error::Disabled)
    );
    assert_eq!(
        machine.finish(start, Observed::Running),
        Ok(Next::StopRequired)
    );
    let stop = machine.begin_manual_stop().unwrap();
    assert_eq!(
        machine.finish(stop, Observed::Stopped),
        Ok(Next::ManualStopped)
    );
}

#[test]
fn manual_enable_during_an_idle_stop_never_reuses_running_state_before_completion() {
    let machine = lifecycle(Desired::Enabled, Observed::Running);
    let stop = machine
        .begin_idle_stop(Duration::ZERO, Instant::now())
        .unwrap();
    machine.manual_stop().unwrap();
    machine.manual_enable().unwrap();
    assert_eq!(
        machine.begin_wake().unwrap_err(),
        Error::TransitionInProgress
    );
    assert_eq!(
        machine.acquire(LeaseKind::Terminal).err(),
        Some(Error::TransitionInProgress)
    );
    assert_eq!(machine.finish(stop, Observed::Stopped), Ok(Next::Sleeping));
    let wake = machine.begin_wake().unwrap();
    assert_eq!(machine.finish(wake, Observed::Running), Ok(Next::Ready));
}

#[test]
fn stale_duplicate_and_other_instance_tickets_cannot_change_state() {
    let machine = lifecycle(Desired::Enabled, Observed::Stopped);
    let another = lifecycle(Desired::Enabled, Observed::Stopped);
    let ticket = machine.begin_wake().unwrap();
    let stale = ticket.clone();
    assert_eq!(
        another.finish(ticket.clone(), Observed::Running),
        Err(Error::StaleTicket)
    );
    assert_eq!(machine.finish(ticket, Observed::Running), Ok(Next::Ready));
    let current = machine
        .begin_idle_stop(Duration::ZERO, Instant::now())
        .unwrap();
    assert_eq!(
        machine.finish(stale, Observed::Stopped),
        Err(Error::StaleTicket)
    );
    assert_eq!(machine.snapshot().unwrap().runtime, Runtime::Stopping);
    assert_eq!(
        machine.finish(current, Observed::Stopped),
        Ok(Next::Sleeping)
    );
}

#[test]
fn unknown_outcome_blocks_all_transitions_until_verified_reconciliation() {
    let machine = lifecycle(Desired::Enabled, Observed::Stopped);
    let start = machine.begin_wake().unwrap();
    assert_eq!(
        machine.finish(start, Observed::Unknown),
        Ok(Next::ReconcileRequired)
    );
    assert_eq!(machine.begin_wake().unwrap_err(), Error::NeedsReconcile);
    assert_eq!(
        machine.acquire(LeaseKind::Http).err(),
        Some(Error::NeedsReconcile)
    );
    machine.manual_stop().unwrap();
    assert_eq!(machine.reconcile(Observed::Running), Ok(Next::StopRequired));
    let stop = machine.begin_manual_stop().unwrap();
    assert_eq!(
        machine.finish(stop, Observed::Stopped),
        Ok(Next::ManualStopped)
    );
}

#[test]
fn abandoned_ticket_and_client_cancellation_do_not_clear_transition() {
    let machine = lifecycle(Desired::Enabled, Observed::Stopped);
    let start = machine.begin_wake().unwrap();
    drop(start);
    assert_eq!(machine.snapshot().unwrap().runtime, Runtime::Starting);
    assert_eq!(
        machine.begin_wake().unwrap_err(),
        Error::TransitionInProgress
    );
    assert_eq!(
        machine.reconcile(Observed::Stopped),
        Err(Error::TransitionInProgress)
    );
}

#[test]
fn idle_timer_is_reset_when_last_session_drops() {
    let machine = lifecycle(Desired::Enabled, Observed::Running);
    let http = machine.acquire(LeaseKind::Http).unwrap();
    drop(http);
    assert_eq!(
        machine
            .begin_idle_stop(Duration::from_secs(60), Instant::now())
            .unwrap_err(),
        Error::IdleTooSoon
    );
    let stop = machine
        .begin_idle_stop(
            Duration::from_secs(60),
            Instant::now() + Duration::from_secs(61),
        )
        .unwrap();
    assert_eq!(machine.finish(stop, Observed::Stopped), Ok(Next::Sleeping));
}

#[test]
fn concurrent_wakes_get_only_one_transition_ticket() {
    let machine = lifecycle(Desired::Enabled, Observed::Stopped);
    let barrier = Arc::new(Barrier::new(33));
    let mut threads = Vec::new();
    for _ in 0..32 {
        let machine = machine.clone();
        let barrier = barrier.clone();
        threads.push(thread::spawn(move || {
            barrier.wait();
            machine.begin_wake()
        }));
    }
    barrier.wait();
    let results: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| matches!(r, Err(Error::TransitionInProgress)))
            .count(),
        31
    );
    let ticket = results.into_iter().find_map(Result::ok).unwrap();
    assert_eq!(machine.finish(ticket, Observed::Running), Ok(Next::Ready));
}

#[test]
fn concurrent_acquire_and_manual_stop_cannot_enable_sleep_during_a_live_lease() {
    for _ in 0..100 {
        let machine = lifecycle(Desired::Enabled, Observed::Running);
        let gate = Arc::new(Barrier::new(3));
        let m = machine.clone();
        let g = gate.clone();
        let acquire = thread::spawn(move || {
            g.wait();
            m.acquire(LeaseKind::Http)
        });
        let m = machine.clone();
        let g = gate.clone();
        let stop = thread::spawn(move || {
            g.wait();
            m.manual_stop().unwrap()
        });
        gate.wait();
        let lease = acquire.join().unwrap();
        stop.join().unwrap();
        match lease {
            Ok(held) => {
                assert_eq!(
                    machine.begin_manual_stop().unwrap_err(),
                    Error::ActiveLeases
                );
                drop(held);
            }
            Err(error) => assert_eq!(error, Error::Disabled),
        }
        let ticket = machine.begin_manual_stop().unwrap();
        assert_eq!(
            machine.finish(ticket, Observed::Stopped),
            Ok(Next::ManualStopped)
        );
    }
}
