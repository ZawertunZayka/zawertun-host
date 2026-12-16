use std::{
    fs,
    path::PathBuf,
    sync::{Arc, Barrier},
    thread,
};
use zawertun_resource_policy::{
    cgroups::CgroupSnapshot,
    reservations::{Error, Kind, Ledger, Observation, Request, ReservationSummary, ResourceId},
    MetricError, Policy, Pressure, Snapshot,
};

const MIB: u64 = 1024 * 1024;
const P:&str="some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n";
fn host() -> Snapshot {
    Snapshot::parse(
        "MemTotal: 1048576 kB\nMemAvailable: 524288 kB\n",
        "0.1 0.1 0.1 1/100 1\n",
        P,
        P,
        P,
    )
    .unwrap()
}
fn policy() -> Policy {
    Policy {
        memory_reserve_bytes: 256 * MIB,
        max_load_per_cpu: 1.0,
        max_cpu_some_avg10: 10.0,
        max_io_some_avg10: 10.0,
        max_io_full_avg10: 10.0,
        max_memory_some_avg10: 10.0,
        max_memory_full_avg10: 10.0,
    }
}
fn observation() -> Observation {
    let p = Pressure {
        some_avg10: 0.0,
        full_avg10: Some(0.0),
    };
    Observation {
        host: host(),
        cgroup: CgroupSnapshot {
            cpu_millis: 2000,
            memory_limit: Some(1024 * MIB),
            memory_headroom: Some(512 * MIB),
            cpu_pressure: p,
            io_pressure: p,
            memory_pressure: p,
        },
    }
}
fn req(id: u8) -> Request {
    let mut project = [0; 16];
    project[0] = id;
    Request {
        resource: ResourceId {
            project,
            kind: Kind::Project,
        },
        memory_bytes: 64 * MIB,
        cpu_millis: 100,
    }
}

#[test]
fn sftp_for_same_project_is_accounted_as_a_distinct_resource() {
    let ledger = Ledger::new(policy(), 1, 100).unwrap();
    ledger.reconcile(&[]).unwrap();
    let project = ledger.reserve(req(1), || Ok(observation())).unwrap();
    let mut sftp = req(1);
    sftp.resource.kind = Kind::Sftp;
    sftp.memory_bytes = 32 * MIB;
    let sftp_token = ledger.reserve(sftp, || Ok(observation())).unwrap();
    assert_eq!(
        ledger.reserve(req(2), || Ok(observation())),
        Err(Error::ProjectLimit)
    );
    ledger
        .release_if_stopped(project, |resource| Ok(resource.kind == Kind::Project))
        .unwrap();
    assert_eq!(
        ledger.reserve(sftp, || Ok(observation())),
        Err(Error::DuplicateResource)
    );
    ledger
        .release_if_stopped(sftp_token, |resource| Ok(resource.kind == Kind::Sftp))
        .unwrap();
}

#[test]
fn concurrent_reservations_cannot_overbook_real_memory() {
    let ledger = Arc::new(Ledger::new(policy(), 300, 100).unwrap());
    ledger.reconcile(&[]).unwrap();
    let barrier = Arc::new(Barrier::new(64));
    let handles: Vec<_> = (0..64)
        .map(|id| {
            let ledger = Arc::clone(&ledger);
            let barrier = Arc::clone(&barrier);
            thread::spawn(move || {
                barrier.wait();
                ledger.reserve(req(id), || Ok(observation()))
            })
        })
        .collect();
    let outcomes: Vec<_> = handles.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(outcomes.iter().filter(|x| x.is_ok()).count(), 4);
    assert_eq!(
        outcomes
            .iter()
            .filter(|x| matches!(x, Err(Error::Policy(_))))
            .count(),
        60
    );
}

#[test]
fn reconciliation_release_and_generation_are_fail_closed() {
    let ledger = Ledger::new(policy(), 3, 100).unwrap();
    assert_eq!(
        ledger.reserve(req(1), || Ok(observation())),
        Err(Error::NotReconciled)
    );
    let running = ledger.reconcile(&[req(1)]).unwrap()[0];
    assert_eq!(ledger.reconcile(&[]), Err(Error::AlreadyReconciled));
    assert_eq!(
        ledger.reserve(req(1), || Ok(observation())),
        Err(Error::DuplicateResource)
    );
    assert_eq!(
        ledger.release_if_stopped(running, |_| Ok(false)),
        Err(Error::StillRunning)
    );
    assert_eq!(
        ledger.release_if_stopped(running, |_| Err(())),
        Err(Error::StateUnavailable)
    );
    assert_eq!(
        ledger.reserve(req(1), || Ok(observation())),
        Err(Error::DuplicateResource)
    );
    ledger.release_if_stopped(running, |_| Ok(true)).unwrap();
    let newer = ledger.reserve(req(1), || Ok(observation())).unwrap();
    assert_eq!(
        ledger.release_if_stopped(running, |_| Ok(true)),
        Err(Error::StaleToken)
    );
    ledger.mark_running(newer).unwrap();
    assert_eq!(
        ledger.reserve(req(2), || Err(MetricError::Read("unavailable"))),
        Err(Error::Metrics(MetricError::Read("unavailable")))
    );
    ledger.release_if_stopped(newer, |_| Ok(true)).unwrap();
}

#[test]
fn cgroup_pressure_cpu_headroom_and_project_limits_reject_without_reserving() {
    let ledger = Ledger::new(policy(), 2, 50).unwrap();
    ledger.reconcile(&[]).unwrap();
    let mut constrained = observation();
    constrained.cgroup.cpu_millis = 100;
    assert_eq!(
        ledger.reserve(req(1), || Ok(constrained)),
        Err(Error::CpuBudget)
    );
    constrained = observation();
    constrained.cgroup.memory_headroom = Some(319 * MIB);
    assert_eq!(
        ledger.reserve(req(1), || Ok(constrained)),
        Err(Error::CgroupMemory)
    );
    constrained = observation();
    constrained.cgroup.io_pressure.some_avg10 = 11.0;
    assert!(matches!(
        ledger.reserve(req(1), || Ok(constrained)),
        Err(Error::Policy(_))
    ));
    constrained = observation();
    constrained.cgroup.io_pressure.some_avg10 = f64::NAN;
    assert!(matches!(
        ledger.reserve(req(1), || Ok(constrained)),
        Err(Error::Policy(_))
    ));
    let first = ledger.reserve(req(1), || Ok(observation())).unwrap();
    let _second = ledger.reserve(req(2), || Ok(observation())).unwrap();
    assert_eq!(
        ledger.reserve(req(3), || Ok(observation())),
        Err(Error::ProjectLimit)
    );
    ledger.release_if_stopped(first, |_| Ok(true)).unwrap();
    assert!(ledger.reserve(req(3), || Ok(observation())).is_ok());
}

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn fixture() -> Fixture {
    let path = std::env::temp_dir().join(format!(
        "zh-cgroup-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&path).unwrap();
    fs::write(path.join("cgroup.controllers"), "cpu memory io cpuset\n").unwrap();
    let parent = path.join("parent");
    let child = parent.join("child");
    fs::create_dir_all(&child).unwrap();
    fs::write(child.join("cpuset.cpus.effective"), "0-3\n").unwrap();
    for (scope, cpu, max, current) in [
        (&parent, "200000 100000", "1073741824", "134217728"),
        (&child, "150000 100000", "629145600", "314572800"),
    ] {
        fs::write(scope.join("cpu.max"), cpu).unwrap();
        fs::write(scope.join("memory.max"), max).unwrap();
        fs::write(scope.join("memory.current"), current).unwrap();
    }
    for scope in [&path, &parent, &child] {
        for name in ["cpu.pressure", "io.pressure", "memory.pressure"] {
            fs::write(scope.join(name), P).unwrap();
        }
    }
    Fixture(path)
}

#[test]
fn cgroup_v2_parent_limits_and_missing_metrics_are_fail_closed() {
    let fixture = fixture();
    let root = &fixture.0;
    let child = root.join("parent/child");
    let s = CgroupSnapshot::read(root, &child).unwrap();
    assert_eq!(s.cpu_millis, 1500);
    assert_eq!(s.memory_limit, Some(600 * MIB));
    assert_eq!(s.memory_headroom, Some(300 * MIB));
    fs::write(root.join("parent/cpu.max"), "50000 100000").unwrap();
    assert_eq!(CgroupSnapshot::read(root, &child).unwrap().cpu_millis, 500);
    fs::write(
        root.join("parent/io.pressure"),
        P.replace("avg10=0.00", "avg10=9.00"),
    )
    .unwrap();
    assert_eq!(
        CgroupSnapshot::read(root, &child)
            .unwrap()
            .io_pressure
            .some_avg10,
        9.0
    );
    fs::remove_file(child.join("memory.max")).unwrap();
    assert!(matches!(
        CgroupSnapshot::read(root, &child),
        Err(MetricError::Read(_))
    ));
    assert!(matches!(
        CgroupSnapshot::read(root, root.parent().unwrap()),
        Err(MetricError::Malformed(_))
    ));
}

#[test]
fn cgroup_cpu_sets_and_quotas_reject_malformed_values() {
    let fixture = fixture();
    let root = &fixture.0;
    let child = root.join("parent/child");
    for invalid in ["", "1-0", "1,1", "1-5,3", "0-1000001", "1--3"] {
        fs::write(child.join("cpuset.cpus.effective"), invalid).unwrap();
        assert!(CgroupSnapshot::read(root, &child).is_err(), "{invalid}");
    }
    fs::write(child.join("cpuset.cpus.effective"), "0,2-3").unwrap();
    for invalid in ["max 0", "1 100000", "-1 100", "max", "100 0", "1 2 3"] {
        fs::write(child.join("cpu.max"), invalid).unwrap();
        assert!(CgroupSnapshot::read(root, &child).is_err(), "{invalid}");
    }
}

#[test]
fn reads_real_cgroup_v2_root_when_available() {
    let root = std::path::Path::new("/sys/fs/cgroup");
    if root.join("cgroup.controllers").is_file() {
        let actual = Observation::read(root, root)
            .expect("available cgroup v2 root must have usable metrics");
        assert!(actual.cgroup.cpu_millis > 0);
        assert!(actual.host.available_bytes() <= actual.host.total_bytes());
    }
}

/// Run with --release --ignored --nocapture. Synthetic observations exclude
/// cgroup reads, Docker and SQL; this measures reservation accounting only.
#[test]
#[ignore = "manual ledger microbenchmark"]
fn ledger_cycle_cost() {
    for size in [0u16, 30, 100, 300] {
        let ledger = Ledger::new(policy(), 400, 100).unwrap();
        let inventory: Vec<_> = (1..=size)
            .map(|id| {
                let mut r = req(0);
                r.resource.project[..2].copy_from_slice(&id.to_le_bytes());
                r.memory_bytes = MIB;
                r.cpu_millis = 1;
                r
            })
            .collect();
        ledger.reconcile(&inventory).unwrap();
        let metrics = observation();
        let mut candidate = req(1);
        candidate.resource.project[15] = 1;
        let mut times = [0u128; 5];
        for sample in &mut times {
            let start = std::time::Instant::now();
            for _ in 0..50_000 {
                let t = ledger
                    .reserve(candidate, || Ok(std::hint::black_box(metrics)))
                    .unwrap();
                ledger.mark_running(t).unwrap();
                ledger.release_if_stopped(t, |_| Ok(true)).unwrap();
            }
            *sample = start.elapsed().as_nanos() / 50_000;
        }
        times.sort();
        println!("inventory={size} median_cycle_ns={}", times[2]);
    }
}

#[test]
fn summary_tracks_recovered_limits_pending_starts_and_verified_stops() {
    let ledger = Ledger::new(policy(), 2, 100).unwrap();
    assert_eq!(ledger.summary(), Err(Error::NotReconciled));
    let mut companion = req(1);
    companion.resource.kind = Kind::Sftp;
    ledger.reconcile(&[req(1), companion]).unwrap();
    let recovered = ReservationSummary {
        projects: 1,
        companions: 1,
        memory_bytes: 128 * MIB,
        cpu_millis: 200,
        ..Default::default()
    };
    assert_eq!(ledger.summary().unwrap(), recovered);
    let token = ledger.reserve(req(2), || Ok(observation())).unwrap();
    let active = ReservationSummary {
        projects: 2,
        memory_bytes: 192 * MIB,
        cpu_millis: 300,
        ..recovered
    };
    assert_eq!(
        ledger.summary().unwrap(),
        ReservationSummary {
            pending: 1,
            pending_memory_bytes: 64 * MIB,
            ..active
        }
    );
    ledger.mark_running(token).unwrap();
    assert_eq!(
        ledger.release_if_stopped(token, |_| Ok(false)),
        Err(Error::StillRunning)
    );
    assert_eq!(ledger.summary().unwrap(), active);
    ledger.release_if_stopped(token, |_| Ok(true)).unwrap();
    assert_eq!(ledger.summary().unwrap(), recovered);
}

#[test]
fn overflow_in_recovered_inventory_never_reports_free_capacity() {
    let ledger = Ledger::new(policy(), 3, 100).unwrap();
    ledger
        .reconcile(&[
            Request {
                memory_bytes: u64::MAX,
                ..req(1)
            },
            req(2),
        ])
        .unwrap();
    assert_eq!(ledger.summary(), Err(Error::CapacityOverflow));
    assert_eq!(
        ledger.reserve(req(3), || Ok(observation())),
        Err(Error::CapacityOverflow)
    );
}
