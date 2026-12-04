//! Linux resource-pressure snapshots and conservative admission checks.
//!
//! This library performs blocking file reads; async callers should use a
//! dedicated blocking task. A snapshot is not a reservation. The scheduler
//! must serialize admission with reservations for pending and running work,
//! recheck after waiting, and reconcile with container state after restart.
use std::{fs::File, io::Read, path::Path};

const MAX_FILE_BYTES: u64 = 16 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MetricError {
    Read(&'static str),
    Malformed(&'static str),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pressure {
    pub some_avg10: f64,
    pub full_avg10: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Snapshot {
    total_bytes: u64,
    available_bytes: u64,
    load_one: f64,
    cpu: Pressure,
    io: Pressure,
    memory: Pressure,
}

#[derive(Clone, Copy, Debug)]
pub struct Policy {
    pub memory_reserve_bytes: u64,
    pub max_load_per_cpu: f64,
    pub max_cpu_some_avg10: f64,
    pub max_io_some_avg10: f64,
    pub max_io_full_avg10: f64,
    pub max_memory_some_avg10: f64,
    pub max_memory_full_avg10: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rejection {
    InsufficientMemory,
    CpuLoad,
    CpuPressure,
    IoSomePressure,
    IoFullPressure,
    MemorySomePressure,
    MemoryFullPressure,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DecisionError {
    InvalidPolicy,
    Rejected(Vec<Rejection>),
}

fn file(root: &Path, path: &'static str) -> Result<String, MetricError> {
    let mut bytes = Vec::new();
    File::open(root.join(path))
        .map_err(|_| MetricError::Read(path))?
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| MetricError::Read(path))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(MetricError::Malformed(path));
    }
    String::from_utf8(bytes).map_err(|_| MetricError::Malformed(path))
}

fn memory_bytes(input: &str) -> Result<(u64, u64), MetricError> {
    let mut total = None;
    let mut available = None;
    for line in input.lines() {
        let mut fields = line.split_whitespace();
        let target = match fields.next() {
            Some("MemTotal:") => &mut total,
            Some("MemAvailable:") => &mut available,
            _ => continue,
        };
        let value = fields.next().and_then(|v| v.parse::<u64>().ok());
        if target.is_some() || fields.next() != Some("kB") || fields.next().is_some() {
            return Err(MetricError::Malformed("meminfo"));
        }
        *target = value.and_then(|v| v.checked_mul(1024));
        if target.is_none() {
            return Err(MetricError::Malformed("meminfo"));
        }
    }
    match (total, available) {
        (Some(t), Some(a)) if t > 0 && a <= t => Ok((t, a)),
        _ => Err(MetricError::Malformed("meminfo")),
    }
}

fn load(input: &str) -> Result<f64, MetricError> {
    let fields: Vec<_> = input.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(MetricError::Malformed("loadavg"));
    }
    let mut averages = [0.0; 3];
    for (out, field) in averages.iter_mut().zip(fields.iter()) {
        *out = field
            .parse::<f64>()
            .map_err(|_| MetricError::Malformed("loadavg"))?;
        if !out.is_finite() || *out < 0.0 {
            return Err(MetricError::Malformed("loadavg"));
        }
    }
    let (active, total) = fields[3]
        .split_once('/')
        .ok_or(MetricError::Malformed("loadavg"))?;
    let active = active
        .parse::<u64>()
        .map_err(|_| MetricError::Malformed("loadavg"))?;
    let total = total
        .parse::<u64>()
        .map_err(|_| MetricError::Malformed("loadavg"))?;
    fields[4]
        .parse::<u64>()
        .map_err(|_| MetricError::Malformed("loadavg"))?;
    if active > total || total == 0 {
        return Err(MetricError::Malformed("loadavg"));
    }
    Ok(averages[0])
}

fn pressure(input: &str, name: &'static str, require_full: bool) -> Result<Pressure, MetricError> {
    let mut some = None;
    let mut full = None;
    for line in input.lines() {
        let mut parts = line.split_whitespace();
        let target = match parts.next() {
            Some("some") => &mut some,
            Some("full") => &mut full,
            _ => return Err(MetricError::Malformed(name)),
        };
        if target.is_some() {
            return Err(MetricError::Malformed(name));
        }
        let mut averages = [None; 3];
        let mut total = None;
        for part in parts {
            let (key, value) = part.split_once('=').ok_or(MetricError::Malformed(name))?;
            if key == "total" {
                if total.is_some() {
                    return Err(MetricError::Malformed(name));
                }
                total = Some(
                    value
                        .parse::<u64>()
                        .map_err(|_| MetricError::Malformed(name))?,
                );
                continue;
            }
            let index = match key {
                "avg10" => 0,
                "avg60" => 1,
                "avg300" => 2,
                _ => return Err(MetricError::Malformed(name)),
            };
            if averages[index].is_some() {
                return Err(MetricError::Malformed(name));
            }
            let value = value
                .parse::<f64>()
                .map_err(|_| MetricError::Malformed(name))?;
            if !value.is_finite() || !(0.0..=100.0).contains(&value) {
                return Err(MetricError::Malformed(name));
            }
            averages[index] = Some(value);
        }
        if total.is_none() || averages.iter().any(Option::is_none) {
            return Err(MetricError::Malformed(name));
        }
        *target = averages[0];
    }
    match (some, full) {
        (Some(s), f) if !require_full || f.is_some() => Ok(Pressure {
            some_avg10: s,
            full_avg10: f,
        }),
        _ => Err(MetricError::Malformed(name)),
    }
}

impl Snapshot {
    /// Read live host metrics through `/proc`. Missing PSI is a hard failure.
    pub fn read() -> Result<Self, MetricError> {
        Self::read_from(Path::new("/proc"))
    }

    /// `root` must be a trusted proc mount or isolated test fixture.
    pub fn read_from(root: &Path) -> Result<Self, MetricError> {
        Self::parse(
            &file(root, "meminfo")?,
            &file(root, "loadavg")?,
            &file(root, "pressure/cpu")?,
            &file(root, "pressure/io")?,
            &file(root, "pressure/memory")?,
        )
    }

    pub fn parse(
        meminfo: &str,
        loadavg: &str,
        cpu: &str,
        io: &str,
        memory: &str,
    ) -> Result<Self, MetricError> {
        let (total_bytes, available_bytes) = memory_bytes(meminfo)?;
        Ok(Self {
            total_bytes,
            available_bytes,
            load_one: load(loadavg)?,
            cpu: pressure(cpu, "pressure/cpu", false)?,
            io: pressure(io, "pressure/io", true)?,
            memory: pressure(memory, "pressure/memory", true)?,
        })
    }
    pub fn total_bytes(&self) -> u64 {
        self.total_bytes
    }
    pub fn available_bytes(&self) -> u64 {
        self.available_bytes
    }
    pub fn load_one(&self) -> f64 {
        self.load_one
    }
    pub fn cpu_pressure(&self) -> Pressure {
        self.cpu
    }
    pub fn io_pressure(&self) -> Pressure {
        self.io
    }
    pub fn memory_pressure(&self) -> Pressure {
        self.memory
    }
}

impl Policy {
    /// `cpu_capacity` is the effective CPU count, accounting for cpuset and
    /// cgroup quota when applicable. It must come from trusted configuration.
    /// Metrics must be refreshed immediately before starting an operation.
    pub fn check(
        &self,
        metrics: &Snapshot,
        requested_bytes: u64,
        cpu_capacity: f64,
    ) -> Result<(), DecisionError> {
        let percentages = [
            self.max_cpu_some_avg10,
            self.max_io_some_avg10,
            self.max_io_full_avg10,
            self.max_memory_some_avg10,
            self.max_memory_full_avg10,
        ];
        if !cpu_capacity.is_finite()
            || cpu_capacity <= 0.0
            || !self.max_load_per_cpu.is_finite()
            || self.max_load_per_cpu < 0.0
            || percentages
                .iter()
                .any(|v| !v.is_finite() || !(0.0..=100.0).contains(v))
        {
            return Err(DecisionError::InvalidPolicy);
        }
        let mut reasons = Vec::new();
        if self
            .memory_reserve_bytes
            .checked_add(requested_bytes)
            .is_none_or(|needed| metrics.available_bytes < needed)
        {
            reasons.push(Rejection::InsufficientMemory);
        }
        if metrics.load_one / cpu_capacity > self.max_load_per_cpu {
            reasons.push(Rejection::CpuLoad);
        }
        if metrics.cpu.some_avg10 > self.max_cpu_some_avg10 {
            reasons.push(Rejection::CpuPressure);
        }
        if metrics.io.some_avg10 > self.max_io_some_avg10 {
            reasons.push(Rejection::IoSomePressure);
        }
        if metrics
            .io
            .full_avg10
            .is_none_or(|x| x > self.max_io_full_avg10)
        {
            reasons.push(Rejection::IoFullPressure);
        }
        if metrics.memory.some_avg10 > self.max_memory_some_avg10 {
            reasons.push(Rejection::MemorySomePressure);
        }
        if metrics
            .memory
            .full_avg10
            .is_none_or(|x| x > self.max_memory_full_avg10)
        {
            reasons.push(Rejection::MemoryFullPressure);
        }
        if reasons.is_empty() {
            Ok(())
        } else {
            Err(DecisionError::Rejected(reasons))
        }
    }
}

pub mod cgroups;
pub mod reservations;
