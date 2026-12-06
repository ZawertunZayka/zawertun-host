//! Fail-closed configuration checks for adopting an existing PHP container.
//!
//! Pure inspect validation, not a sandbox attestation. Mount source paths must
//! additionally be opened/verified by the storage broker; effective cgroups,
//! seccomp/LSM enforcement, firewall and complete discovery need host checks.
//! No configuration or legacy restart policy is modified here.
use crate::companion_profile::{environment_valid, same_set, strings_equal};
use crate::inventory::{
    verify_resource_profile, ProfileError, ResourceCeilings, VerifiedResourceProfile,
};
use bollard::models::{
    ContainerInspectResponse, HostConfigCgroupnsModeEnum, RestartPolicyNameEnum,
};
use std::path::{Component, Path};
use uuid::Uuid;

// Baseline from Moby daemon/pkg/oci/defaults.go; per-CPU masks and
// additional protective paths may be present. Never accept a missing baseline.
const MASKED: &[&str] = &[
    "/proc/acpi",
    "/proc/asound",
    "/proc/interrupts",
    "/proc/kcore",
    "/proc/keys",
    "/proc/latency_stats",
    "/proc/sched_debug",
    "/proc/scsi",
    "/proc/timer_list",
    "/proc/timer_stats",
    "/sys/devices/virtual/powercap",
    "/sys/firmware",
];
const READONLY: &[&str] = &[
    "/proc/bus",
    "/proc/fs",
    "/proc/irq",
    "/proc/sys",
    "/proc/sysrq-trigger",
];
fn contains_paths(actual: &Option<Vec<String>>, required: &[&str]) -> bool {
    actual.as_ref().is_some_and(|paths| {
        paths.len() <= 4096
            && required
                .iter()
                .all(|required| paths.iter().any(|path| path == required))
    })
}

pub enum LsmExpectation<'a> {
    AppArmor(&'a str),
    Selinux { process: &'a str, mount: &'a str },
}

/// Supplied by trusted image/storage/host configuration, never tenant input.
pub struct PhpPolicy<'a> {
    pub resources: ResourceCeilings,
    pub projects_root: &'a Path,
    pub image_id: &'a str,
    pub network_id: &'a str,
    pub lsm: LsmExpectation<'a>,
    /// From the independently approved immutable image, never this container.
    pub expected_image_entrypoint: &'a [&'a str],
    pub expected_image_command: &'a [&'a str],
    /// Approved image defaults merged with trusted per-project configuration.
    pub expected_environment: &'a [&'a str],
}

#[derive(Debug, PartialEq, Eq)]
pub enum PhpProfileError {
    Policy,
    Resource(ProfileError),
    Image,
    Command,
    Isolation,
    Mounts,
    Network,
    Restart,
    Logs,
}

fn empty<T>(value: &Option<Vec<T>>) -> bool {
    value.as_ref().is_none_or(Vec::is_empty)
}
fn blank(value: &Option<String>) -> bool {
    value.as_ref().is_none_or(String::is_empty)
}
fn id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn label(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && !value.contains("unconfined")
        && !value.chars().any(char::is_control)
}

pub fn verify_php_configuration(
    value: &ContainerInspectResponse,
    project: Uuid,
    owner: Uuid,
    policy: &PhpPolicy<'_>,
) -> Result<VerifiedResourceProfile, PhpProfileError> {
    let root = policy
        .projects_root
        .to_str()
        .ok_or(PhpProfileError::Policy)?;
    if !policy.projects_root.is_absolute()
        || root == "/"
        || root.ends_with('/')
        || root.contains([':', '\\'])
        || root.chars().any(char::is_control)
        || policy
            .projects_root
            .components()
            .any(|c| !matches!(c, Component::RootDir | Component::Normal(_)))
        || !environment_valid(policy.expected_environment)
        || policy.expected_image_entrypoint.len() > 16
        || policy.expected_image_command.len() > 32
        || policy
            .expected_image_entrypoint
            .iter()
            .chain(policy.expected_image_command)
            .any(|value| value.len() > 4096 || value.contains(['\0', '\r', '\n']))
        || !id(policy.network_id)
        || !policy.image_id.strip_prefix("sha256:").is_some_and(id)
    {
        return Err(PhpProfileError::Policy);
    }
    let profile = verify_resource_profile(value, project, owner, policy.resources)
        .map_err(PhpProfileError::Resource)?;
    if value.image.as_deref() != Some(policy.image_id) {
        return Err(PhpProfileError::Image);
    }
    let config = value.config.as_ref().ok_or(PhpProfileError::Isolation)?;
    if config.env.as_ref().is_some_and(|env| env.len() > 128) {
        return Err(PhpProfileError::Command);
    }
    let environment = config
        .env
        .as_ref()
        .map(|values| values.iter().map(String::as_str).collect::<Vec<_>>())
        .unwrap_or_default();
    if !strings_equal(&config.entrypoint, policy.expected_image_entrypoint)
        || !strings_equal(&config.cmd, policy.expected_image_command)
        || !environment_valid(&environment)
        || !same_set(environment.iter().copied(), policy.expected_environment)
    {
        return Err(PhpProfileError::Command);
    }
    let host = value
        .host_config
        .as_ref()
        .ok_or(PhpProfileError::Isolation)?;
    let lsm_ok = match &policy.lsm {
        LsmExpectation::AppArmor(expected) => {
            label(expected) && value.app_armor_profile.as_deref() == Some(*expected)
        }
        LsmExpectation::Selinux { process, mount } => {
            label(process)
                && label(mount)
                && value.process_label.as_deref() == Some(*process)
                && value.mount_label.as_deref() == Some(*mount)
        }
    };
    if config.user.as_deref() != Some("1000:1000")
        || config.working_dir.as_deref() != Some("/var/www/html")
        || host.readonly_rootfs != Some(true)
        || host.privileged != Some(false)
        // Docker reports this unsupported cgroups-v2 flag as null/unset.
        // Unset uses the daemon default (OOM killer enabled); never allow true.
        || host.oom_kill_disable == Some(true)
        || host.cap_drop.as_deref() != Some(&["ALL".to_owned()][..])
        || !empty(&host.cap_add)
        || host.security_opt.as_deref() != Some(&["no-new-privileges:true".to_owned()][..])
        || !lsm_ok
        || host.cgroupns_mode != Some(HostConfigCgroupnsModeEnum::PRIVATE)
        || host.ipc_mode.as_deref() != Some("private")
        || !blank(&host.pid_mode)
        || !blank(&host.uts_mode)
        || !blank(&host.userns_mode)
        || !contains_paths(&host.masked_paths, MASKED)
        || !contains_paths(&host.readonly_paths, READONLY)
        || host.runtime.as_deref() != Some("runc")
        || !empty(&host.devices)
        || !empty(&host.device_requests)
        || !empty(&host.device_cgroup_rules)
        || !empty(&host.group_add)
        || host.oom_score_adj.unwrap_or(0) < 0
        || host.cpu_realtime_period.unwrap_or(0) != 0
        || host.cpu_realtime_runtime.unwrap_or(0) != 0
        || host.sysctls.as_ref().is_some_and(|v| !v.is_empty())
    {
        return Err(PhpProfileError::Isolation);
    }
    let source = format!("{root}/{project}");
    let bind = format!("{source}:/var/www/html:rw");
    let tmpfs = host.tmpfs.as_ref().ok_or(PhpProfileError::Mounts)?;
    // Strict template matching is deliberate: alternative normalization must
    // be reviewed against real Docker fixtures, never silently accepted.
    if host.binds.as_deref() != Some(&[bind][..])
        || !empty(&host.mounts)
        || !empty(&host.volumes_from)
        || !empty(&config.volumes)
        || !blank(&host.volume_driver)
        || !blank(&host.container_id_file)
        || tmpfs.len() != 1
        || tmpfs.get("/tmp").map(String::as_str)
            != Some("rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000")
    {
        return Err(PhpProfileError::Mounts);
    }
    let mounts = value.mounts.as_ref().ok_or(PhpProfileError::Mounts)?;
    // Docker may omit tmpfs from Mounts; if present, only the configured /tmp
    // is accepted. Require exactly one independently reported project bind.
    let mut binds = 0;
    let mut temporary = 0;
    for mount in mounts {
        match (mount.typ.as_deref(), mount.destination.as_deref()) {
            (Some("bind"), Some("/var/www/html"))
                if mount.source.as_deref() == Some(source.as_str())
                    && mount.rw == Some(true)
                    && mount.mode.as_deref() == Some("rw")
                    && mount.propagation.as_deref() == Some("rprivate")
                    && blank(&mount.name)
                    && blank(&mount.driver) =>
            {
                binds += 1
            }
            (Some("tmpfs"), Some("/tmp"))
                if blank(&mount.source)
                    && blank(&mount.name)
                    && blank(&mount.driver)
                    && mount.rw == Some(true)
                    && blank(&mount.propagation)
                    && (blank(&mount.mode)
                        || mount.mode.as_deref()
                            == Some("rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000")) =>
            {
                temporary += 1
            }
            _ => return Err(PhpProfileError::Mounts),
        }
    }
    if binds != 1 || temporary > 1 {
        return Err(PhpProfileError::Mounts);
    }
    if host.restart_policy.as_ref().is_none_or(|p| {
        p.name != Some(RestartPolicyNameEnum::NO) || p.maximum_retry_count.unwrap_or(0) != 0
    }) || host.auto_remove != Some(false)
    {
        return Err(PhpProfileError::Restart);
    }
    let network_name = format!("zh-net-{project}");
    let settings = value
        .network_settings
        .as_ref()
        .ok_or(PhpProfileError::Network)?;
    let networks = settings.networks.as_ref().ok_or(PhpProfileError::Network)?;
    if host.network_mode.as_deref() != Some(network_name.as_str())
        || host.publish_all_ports != Some(false)
        || host.port_bindings.as_ref().is_some_and(|p| !p.is_empty())
        || !empty(&host.links)
        || !empty(&host.extra_hosts)
        || networks.len() != 1
        || networks
            .get(&network_name)
            .and_then(|n| n.network_id.as_deref())
            != Some(policy.network_id)
        || settings.ports.as_ref().is_some_and(|ports| {
            ports
                .values()
                .any(|v| v.as_ref().is_some_and(|v| !v.is_empty()))
        })
    {
        return Err(PhpProfileError::Network);
    }
    let log = host.log_config.as_ref().ok_or(PhpProfileError::Logs)?;
    let options = log.config.as_ref().ok_or(PhpProfileError::Logs)?;
    if log.typ.as_deref() != Some("json-file")
        || options.len() != 2
        || options.get("max-size").map(String::as_str) != Some("5m")
        || options.get("max-file").map(String::as_str) != Some("2")
    {
        return Err(PhpProfileError::Logs);
    }
    Ok(profile)
}
