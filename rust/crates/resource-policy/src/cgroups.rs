//! Effective cgroup v2 limits for a trusted host-side workload scope.
//!
//! The Docker daemon normally creates workloads in a different cgroup from the
//! broker itself. Callers must point to the common host-side ancestor of the
//! workloads, not blindly use `/proc/self/cgroup` from inside the broker.
use crate::{pressure, DecisionError, MetricError, Policy, Pressure, Rejection};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CgroupSnapshot {
    /// Effective CPU quota after applying all ancestor quotas and cpuset.
    pub cpu_millis: u64,
    /// Tightest finite memory.max, if any ancestor has one.
    pub memory_limit: Option<u64>,
    /// Tightest available bytes under finite ancestor memory.max limits.
    pub memory_headroom: Option<u64>,
    /// Highest PSI average observed in the scope and each ancestor.
    pub cpu_pressure: Pressure,
    pub io_pressure: Pressure,
    pub memory_pressure: Pressure,
}

fn text(path: &Path) -> Result<String, MetricError> {
    use std::io::Read;
    let mut value = Vec::new();
    fs::File::open(path)
        .map_err(|_| MetricError::Read("cgroup v2"))?
        .take(16 * 1024 + 1)
        .read_to_end(&mut value)
        .map_err(|_| MetricError::Read("cgroup v2"))?;
    if value.len() > 16 * 1024 {
        return Err(MetricError::Malformed("cgroup v2"));
    }
    String::from_utf8(value).map_err(|_| MetricError::Malformed("cgroup v2"))
}
fn number(s: &str) -> Result<u64, MetricError> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(MetricError::Malformed("cgroup v2"));
    }
    s.parse().map_err(|_| MetricError::Malformed("cgroup v2"))
}
fn cpu_set(s: &str) -> Result<u64, MetricError> {
    let mut count = 0u64;
    let mut previous = None;
    for item in s.trim().split(',') {
        let (start, end) = if let Some((a, b)) = item.split_once('-') {
            (number(a)?, number(b)?)
        } else {
            let n = number(item)?;
            (n, n)
        };
        if end < start || end > 1_000_000 || previous.is_some_and(|p| start <= p) {
            return Err(MetricError::Malformed("cpuset.cpus.effective"));
        }
        count = count
            .checked_add(end - start + 1)
            .ok_or(MetricError::Malformed("cpuset.cpus.effective"))?;
        previous = Some(end);
    }
    if count == 0 {
        Err(MetricError::Malformed("cpuset.cpus.effective"))
    } else {
        Ok(count)
    }
}
fn cpu_quota(value: &str) -> Result<Option<u64>, MetricError> {
    let parts: Vec<_> = value.split_whitespace().collect();
    if parts.len() != 2 {
        return Err(MetricError::Malformed("cpu.max"));
    }
    let period = number(parts[1])?;
    if period == 0 {
        return Err(MetricError::Malformed("cpu.max"));
    }
    if parts[0] == "max" {
        return Ok(None);
    }
    let quota = number(parts[0])?;
    let milli = (quota as u128 * 1000 / period as u128)
        .try_into()
        .map_err(|_| MetricError::Malformed("cpu.max"))?;
    if milli == 0 {
        return Err(MetricError::Malformed("cpu.max"));
    }
    Ok(Some(milli))
}
fn min_option(current: Option<u64>, new: u64) -> Option<u64> {
    Some(current.map_or(new, |old| old.min(new)))
}
fn merge_pressure(previous: Option<Pressure>, next: Pressure) -> Pressure {
    match previous {
        None => next,
        Some(old) => Pressure {
            some_avg10: old.some_avg10.max(next.some_avg10),
            full_avg10: match (old.full_avg10, next.full_avg10) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (Some(a), None) | (None, Some(a)) => Some(a),
                _ => None,
            },
        },
    }
}

impl CgroupSnapshot {
    /// All paths are trusted administrator configuration, never tenant input.
    /// `scope` must be a cgroup ancestor encompassing all managed workloads.
    pub fn read(root: &Path, scope: &Path) -> Result<Self, MetricError> {
        let root = fs::canonicalize(root).map_err(|_| MetricError::Read("cgroup root"))?;
        let scope = fs::canonicalize(scope).map_err(|_| MetricError::Read("cgroup scope"))?;
        if !scope.starts_with(&root) || !root.join("cgroup.controllers").is_file() {
            return Err(MetricError::Malformed("cgroup scope"));
        }
        let cpus = cpu_set(&text(&scope.join("cpuset.cpus.effective"))?)?;
        let mut cpu_millis = cpus
            .checked_mul(1000)
            .ok_or(MetricError::Malformed("cpuset.cpus.effective"))?;
        let mut limit = None;
        let mut headroom = None;
        let mut path: PathBuf = scope;
        let (mut cpu_pressure, mut io_pressure, mut memory_pressure) = (None, None, None);
        loop {
            let is_root = path == root;
            cpu_pressure = Some(merge_pressure(
                cpu_pressure,
                pressure(&text(&path.join("cpu.pressure"))?, "cpu.pressure", false)?,
            ));
            io_pressure = Some(merge_pressure(
                io_pressure,
                pressure(&text(&path.join("io.pressure"))?, "io.pressure", true)?,
            ));
            memory_pressure = Some(merge_pressure(
                memory_pressure,
                pressure(
                    &text(&path.join("memory.pressure"))?,
                    "memory.pressure",
                    true,
                )?,
            ));
            let cpu_path = path.join("cpu.max");
            // cgroup v2 root intentionally has no resource-control files.
            if !(is_root && !cpu_path.exists()) {
                if let Some(value) = cpu_quota(&text(&cpu_path)?)? {
                    cpu_millis = cpu_millis.min(value);
                }
            }
            let max_path = path.join("memory.max");
            let current_path = path.join("memory.current");
            if !(is_root && !max_path.exists() && !current_path.exists()) {
                let max = text(&max_path)?;
                let current = number(text(&current_path)?.trim())?;
                if max.trim() != "max" {
                    let max = number(max.trim())?;
                    if max == 0 {
                        return Err(MetricError::Malformed("memory.max"));
                    }
                    limit = min_option(limit, max);
                    headroom = min_option(headroom, max.saturating_sub(current));
                }
            }
            if is_root {
                break;
            }
            if !path.pop() || !path.starts_with(&root) {
                return Err(MetricError::Malformed("cgroup scope"));
            }
        }
        Ok(Self {
            cpu_millis,
            memory_limit: limit,
            memory_headroom: headroom,
            cpu_pressure: cpu_pressure.ok_or(MetricError::Malformed("cpu.pressure"))?,
            io_pressure: io_pressure.ok_or(MetricError::Malformed("io.pressure"))?,
            memory_pressure: memory_pressure.ok_or(MetricError::Malformed("memory.pressure"))?,
        })
    }

    pub(crate) fn check_pressure(&self, policy: &Policy) -> Result<(), DecisionError> {
        let metrics = [
            Some(self.cpu_pressure.some_avg10),
            Some(self.io_pressure.some_avg10),
            self.io_pressure.full_avg10,
            Some(self.memory_pressure.some_avg10),
            self.memory_pressure.full_avg10,
        ];
        if metrics.into_iter().any(|entry| {
            entry.is_none_or(|value| !value.is_finite() || !(0.0..=100.0).contains(&value))
        }) {
            return Err(DecisionError::InvalidPolicy);
        }
        let mut reasons = Vec::new();
        if self.cpu_pressure.some_avg10 > policy.max_cpu_some_avg10 {
            reasons.push(Rejection::CpuPressure);
        }
        if self.io_pressure.some_avg10 > policy.max_io_some_avg10 {
            reasons.push(Rejection::IoSomePressure);
        }
        if self
            .io_pressure
            .full_avg10
            .is_none_or(|v| v > policy.max_io_full_avg10)
        {
            reasons.push(Rejection::IoFullPressure);
        }
        if self.memory_pressure.some_avg10 > policy.max_memory_some_avg10 {
            reasons.push(Rejection::MemorySomePressure);
        }
        if self
            .memory_pressure
            .full_avg10
            .is_none_or(|v| v > policy.max_memory_full_avg10)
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
