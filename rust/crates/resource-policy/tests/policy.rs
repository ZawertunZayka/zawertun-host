use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use zawertun_resource_policy::{DecisionError, MetricError, Policy, Rejection, Snapshot};

const MEMORY: &str = "MemTotal: 1048576 kB\nMemFree: 1 kB\nMemAvailable: 524288 kB\n";
const LOAD: &str = "2.00 1.50 1.00 2/100 123\n";
const CPU: &str = "some avg10=20.00 avg60=2.00 avg300=0.00 total=4\n";
const IO: &str = "some avg10=8.00 avg60=2.00 avg300=0.00 total=4\nfull avg10=2.00 avg60=1.00 avg300=0.00 total=2\n";
const MEM_PRESSURE: &str = "some avg10=6.00 avg60=1.00 avg300=0.00 total=4\nfull avg10=1.00 avg60=0.00 avg300=0.00 total=2\n";
fn snap() -> Snapshot {
    Snapshot::parse(MEMORY, LOAD, CPU, IO, MEM_PRESSURE).unwrap()
}
fn policy() -> Policy {
    Policy {
        memory_reserve_bytes: 256 * 1024 * 1024,
        max_load_per_cpu: 1.0,
        max_cpu_some_avg10: 20.0,
        max_io_some_avg10: 8.0,
        max_io_full_avg10: 2.0,
        max_memory_some_avg10: 6.0,
        max_memory_full_avg10: 1.0,
    }
}

#[test]
fn parses_linux_data_and_accepts_exact_thresholds() {
    let s = snap();
    assert_eq!(s.total_bytes(), 1024 * 1024 * 1024);
    assert_eq!(s.available_bytes(), 512 * 1024 * 1024);
    assert_eq!(s.cpu_pressure().full_avg10, None);
    assert_eq!(s.io_pressure().full_avg10, Some(2.0));
    assert_eq!(s.memory_pressure().full_avg10, Some(1.0));
    assert_eq!(policy().check(&s, 256 * 1024 * 1024, 2.0), Ok(()));
}

#[test]
fn reports_each_pressure_and_memory_rejection() {
    let mut p = policy();
    p.max_load_per_cpu = 0.9;
    p.max_cpu_some_avg10 = 19.9;
    p.max_io_some_avg10 = 7.9;
    p.max_io_full_avg10 = 1.9;
    p.max_memory_some_avg10 = 5.9;
    p.max_memory_full_avg10 = 0.9;
    assert_eq!(
        p.check(&snap(), 256 * 1024 * 1024 + 1, 2.0),
        Err(DecisionError::Rejected(vec![
            Rejection::InsufficientMemory,
            Rejection::CpuLoad,
            Rejection::CpuPressure,
            Rejection::IoSomePressure,
            Rejection::IoFullPressure,
            Rejection::MemorySomePressure,
            Rejection::MemoryFullPressure
        ]))
    );
    assert_eq!(
        policy().check(&snap(), u64::MAX, 2.0),
        Err(DecisionError::Rejected(vec![Rejection::InsufficientMemory]))
    );
}

#[test]
fn rejects_invalid_settings_even_with_valid_metrics() {
    for capacity in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(
            policy().check(&snap(), 0, capacity),
            Err(DecisionError::InvalidPolicy)
        );
    }
    let mut p = policy();
    p.max_cpu_some_avg10 = f64::NAN;
    assert_eq!(p.check(&snap(), 0, 2.0), Err(DecisionError::InvalidPolicy));
    p = policy();
    p.max_io_full_avg10 = 101.0;
    assert_eq!(p.check(&snap(), 0, 2.0), Err(DecisionError::InvalidPolicy));
    p = policy();
    p.max_load_per_cpu = -0.1;
    assert_eq!(p.check(&snap(), 0, 2.0), Err(DecisionError::InvalidPolicy));
}

#[test]
fn refuses_missing_duplicate_and_nonsensical_metrics() {
    for mem in [
        "MemTotal: 100 kB\n",
        "MemTotal: 100 kB\nMemAvailable: 101 kB\n",
        "MemTotal: 100 MB\nMemAvailable: 1 kB\n",
        "MemTotal: 2 kB\nMemTotal: 3 kB\nMemAvailable: 1 kB\n",
        "MemTotal: 18446744073709551615 kB\nMemAvailable: 1 kB\n",
    ] {
        assert_eq!(
            Snapshot::parse(mem, LOAD, CPU, IO, MEM_PRESSURE),
            Err(MetricError::Malformed("meminfo"))
        );
    }
    for value in [
        "",
        "NaN 1 1 1/100 1",
        "inf 1 1 1/100 1",
        "1 1 1 12/4 1",
        "-1 1 1 1/5 1",
    ] {
        assert_eq!(
            Snapshot::parse(MEMORY, value, CPU, IO, MEM_PRESSURE),
            Err(MetricError::Malformed("loadavg"))
        );
    }
    for value in [
        "some avg10=nan\n",
        "some avg10=101\n",
        "some avg10=1 avg10=2\n",
        "full avg10=1\n",
        "some avg10=1\nsome avg10=2\n",
    ] {
        assert_eq!(
            Snapshot::parse(MEMORY, LOAD, value, IO, MEM_PRESSURE),
            Err(MetricError::Malformed("pressure/cpu"))
        );
    }
    assert_eq!(
        Snapshot::parse(MEMORY, LOAD, CPU, "some avg10=1\n", MEM_PRESSURE),
        Err(MetricError::Malformed("pressure/io"))
    );
    assert_eq!(
        Snapshot::parse(MEMORY, LOAD, CPU, IO, "some avg10=1\n"),
        Err(MetricError::Malformed("pressure/memory"))
    );
}

struct Fixture(PathBuf);
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
#[test]
fn reads_all_required_files_and_fails_closed_when_missing_or_oversized() {
    let path = std::env::temp_dir().join(format!(
        "zawertun-proc-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&path).unwrap();
    let fixture = Fixture(path);
    let root = &fixture.0;
    fs::create_dir(root.join("pressure")).unwrap();
    for (name, data) in [
        ("meminfo", MEMORY),
        ("loadavg", LOAD),
        ("pressure/cpu", CPU),
        ("pressure/io", IO),
        ("pressure/memory", MEM_PRESSURE),
    ] {
        fs::write(root.join(name), data).unwrap();
    }
    assert_eq!(Snapshot::read_from(root).unwrap(), snap());
    fs::remove_file(root.join("pressure/io")).unwrap();
    assert_eq!(
        Snapshot::read_from(root),
        Err(MetricError::Read("pressure/io"))
    );
    fs::write(root.join("pressure/io"), "x".repeat(16 * 1024 + 1)).unwrap();
    assert_eq!(
        Snapshot::read_from(root),
        Err(MetricError::Malformed("pressure/io"))
    );
}

#[test]
fn reads_actual_linux_proc_metrics_when_supported() {
    let snapshot = Snapshot::read().expect("Linux procfs with PSI is required for this test");
    assert!(snapshot.total_bytes() >= snapshot.available_bytes());
    assert!(snapshot.cpu_pressure().some_avg10 >= 0.0);
}
