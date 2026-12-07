//! Pure adoption checks for project companion containers, not host attestation.
//!
//! Inputs must come from trusted PostgreSQL identities, independently inspected
//! immutable images/volumes/networks and the approved deployment recipe. Never
//! construct policy from the container response being checked. Legacy ownerless
//! labels remain supported through exact names/project labels and the trusted
//! owner mapping. Restart policies, LSM/kernel/network enforcement and surviving
//! sessions still require explicit writer handoff and independent host checks.
use crate::php_profile::LsmExpectation;
use bollard::models::{
    ContainerInspectResponse, ContainerStateStatusEnum, HostConfigCgroupnsModeEnum,
    RestartPolicyNameEnum,
};
use std::{
    collections::HashSet,
    path::{Component, Path},
};
use uuid::Uuid;
use zawertun_resource_policy::reservations::{Kind, Request, ResourceId};

pub struct ExpectedNetwork<'a> {
    pub name: &'a str,
    pub id: &'a str,
}
pub struct CompanionPolicy<'a> {
    pub projects_root: &'a Path,
    pub secrets_root: &'a Path,
    pub image_id: &'a str,
    pub lsm: LsmExpectation<'a>,
    pub networks: &'a [ExpectedNetwork<'a>],
    /// From the independent volume inspect, not the container Mounts list.
    pub key_volume_mountpoint: Option<&'a Path>,
    pub native_sftp_port: Option<u16>,
    pub expected_image_entrypoint: &'a [&'a str],
    pub expected_image_command: &'a [&'a str],
    /// Independently merged image defaults plus approved per-project settings.
    pub expected_environment: &'a [&'a str],
}

pub struct VerifiedCompanion {
    pub container_id: String,
    pub project: Uuid,
    pub owner: Uuid,
    pub kind: Kind,
    pub request: Request,
    pub running: bool,
    pub pids_limit: u64,
}
#[derive(Debug, PartialEq, Eq)]
pub enum CompanionError {
    Policy,
    Identity,
    State,
    Resources,
    Image,
    Isolation,
    Command,
    Mounts,
    Network,
    Restart,
    Logs,
}

/// The longest matching prefix wins; callers must separately parse project IDs.
pub fn companion_kind(name: &str, project: Uuid) -> Option<Kind> {
    for (prefix, kind) in [
        ("zh-n2f-sftp-", Kind::Net2FtpSftp),
        ("zh-n2f-gateway-", Kind::Net2FtpGateway),
        ("zh-n2f-", Kind::Net2FtpApp),
        ("zh-sftp-", Kind::Sftp),
    ] {
        if name == format!("/{prefix}{project}") {
            return Some(kind);
        }
    }
    None
}
fn full_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|v| v.is_ascii_digit() || (b'a'..=b'f').contains(&v))
}
fn path(value: &Path) -> Option<&str> {
    let text = value.to_str()?;
    (value.is_absolute()
        && text != "/"
        && !text.ends_with('/')
        && !text.contains([':', '\\'])
        && !text.chars().any(char::is_control)
        && value
            .components()
            .all(|v| matches!(v, Component::RootDir | Component::Normal(_))))
    .then_some(text)
}
fn empty<T>(value: &Option<Vec<T>>) -> bool {
    value.as_ref().is_none_or(Vec::is_empty)
}
fn blank(value: &Option<String>) -> bool {
    value.as_ref().is_none_or(String::is_empty)
}
pub(crate) fn strings_equal(actual: &Option<Vec<String>>, expected: &[&str]) -> bool {
    match actual {
        None => expected.is_empty(),
        Some(values) => values
            .iter()
            .map(String::as_str)
            .eq(expected.iter().copied()),
    }
}
pub(crate) fn same_set<'a>(actual: impl IntoIterator<Item = &'a str>, expected: &[&str]) -> bool {
    let actual: Vec<_> = actual
        .into_iter()
        .take(expected.len().saturating_add(1))
        .collect();
    actual.len() == expected.len()
        && actual.iter().copied().collect::<HashSet<_>>().len() == actual.len()
        && expected.iter().all(|v| actual.contains(v))
}
pub(crate) fn environment_valid(env: &[&str]) -> bool {
    let mut keys = HashSet::new();
    env.len() <= 128
        && env.iter().all(|value| {
            let Some((key, _)) = value.split_once('=') else {
                return false;
            };
            value.len() <= 8192
                && !value.contains(['\0', '\r', '\n'])
                && !key.is_empty()
                && key
                    .bytes()
                    .all(|v| v.is_ascii_uppercase() || v.is_ascii_digit() || v == b'_')
                && keys.insert(key)
        })
}
fn safe_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 512
        && !label.contains("unconfined")
        && !label.chars().any(char::is_control)
}
const CAPS: &[&str] = &["CHOWN", "DAC_OVERRIDE", "SETUID", "SETGID", "SYS_CHROOT"];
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
fn contains_paths(actual: &Option<Vec<String>>, expected: &[&str]) -> bool {
    actual
        .as_ref()
        .is_some_and(|p| p.len() <= 4096 && expected.iter().all(|v| p.iter().any(|p| p == v)))
}
struct ExpectedMount {
    typ: &'static str,
    source: String,
    destination: &'static str,
    mode: &'static str,
    writable: bool,
    name: Option<String>,
}

pub fn verify_companion_configuration(
    value: &ContainerInspectResponse,
    project: Uuid,
    owner: Uuid,
    policy: &CompanionPolicy<'_>,
) -> Result<VerifiedCompanion, CompanionError> {
    if project.is_nil() || owner.is_nil() {
        return Err(CompanionError::Identity);
    }
    let root = path(policy.projects_root).ok_or(CompanionError::Policy)?;
    let secrets = path(policy.secrets_root).ok_or(CompanionError::Policy)?;
    if policy.projects_root.starts_with(policy.secrets_root)
        || policy.secrets_root.starts_with(policy.projects_root)
    {
        return Err(CompanionError::Policy);
    }
    if !policy.image_id.strip_prefix("sha256:").is_some_and(full_id)
        || !environment_valid(policy.expected_environment)
        || policy.expected_image_entrypoint.len() > 16
        || policy.expected_image_command.len() > 32
        || policy
            .expected_image_entrypoint
            .iter()
            .chain(policy.expected_image_command)
            .any(|s| s.len() > 4096 || s.contains(['\0', '\r', '\n']))
    {
        return Err(CompanionError::Policy);
    }
    let kind = companion_kind(
        value.name.as_deref().ok_or(CompanionError::Identity)?,
        project,
    )
    .ok_or(CompanionError::Identity)?;
    let id = value
        .id
        .as_deref()
        .filter(|v| full_id(v))
        .ok_or(CompanionError::Identity)?;
    let config = value.config.as_ref().ok_or(CompanionError::Identity)?;
    let labels = config.labels.as_ref().ok_or(CompanionError::Identity)?;
    if labels.get("zawertun.project").map(String::as_str) != Some(project.to_string().as_str())
        || labels
            .get("zawertun.owner")
            .is_some_and(|v| v != &owner.to_string())
    {
        return Err(CompanionError::Identity);
    }
    let role = match kind {
        Kind::Sftp => None,
        Kind::Net2FtpApp => Some("app"),
        Kind::Net2FtpSftp => Some("sftp"),
        Kind::Net2FtpGateway => Some("gateway"),
        Kind::Project => unreachable!(),
    };
    if labels.get("zawertun.net2ftp").map(String::as_str) != role {
        return Err(CompanionError::Identity);
    }
    let state = value.state.as_ref().ok_or(CompanionError::State)?;
    if state.paused != Some(false) || state.restarting != Some(false) || state.dead != Some(false) {
        return Err(CompanionError::State);
    }
    let running = match (state.status, state.running) {
        (Some(ContainerStateStatusEnum::RUNNING), Some(true)) => true,
        (
            Some(ContainerStateStatusEnum::CREATED | ContainerStateStatusEnum::EXITED),
            Some(false),
        ) => false,
        _ => return Err(CompanionError::State),
    };
    let host = value
        .host_config
        .as_ref()
        .ok_or(CompanionError::Resources)?;
    let positive = |v: Option<i64>| {
        v.and_then(|v| u64::try_from(v).ok())
            .filter(|v| *v > 0)
            .ok_or(CompanionError::Resources)
    };
    let memory = positive(host.memory)?;
    let cpu = positive(host.nano_cpus)?;
    let pids = positive(host.pids_limit)?;
    let (memory_cap, cpu_cap, pids_cap) = match kind {
        Kind::Sftp | Kind::Net2FtpSftp => (32 * 1024 * 1024, 100_000_000, 24),
        Kind::Net2FtpApp => (128 * 1024 * 1024, 250_000_000, 48),
        Kind::Net2FtpGateway => (16 * 1024 * 1024, 100_000_000, 24),
        Kind::Project => unreachable!(),
    };
    if memory > memory_cap || cpu > cpu_cap || pids > pids_cap || host.memory_swap != host.memory {
        return Err(CompanionError::Resources);
    }
    if value.image.as_deref() != Some(policy.image_id) {
        return Err(CompanionError::Image);
    }
    let expected_user = match kind {
        Kind::Sftp => ["", "root", "0"].as_slice(),
        Kind::Net2FtpSftp => ["root", "0"].as_slice(),
        Kind::Net2FtpApp => ["www-data", "82", "82:82"].as_slice(),
        Kind::Net2FtpGateway => ["nginx", "101", "101:101"].as_slice(),
        Kind::Project => unreachable!(),
    };
    let lsm = match &policy.lsm {
        LsmExpectation::AppArmor(v) => {
            safe_label(v) && value.app_armor_profile.as_deref() == Some(*v)
        }
        LsmExpectation::Selinux { process, mount } => {
            safe_label(process)
                && safe_label(mount)
                && value.process_label.as_deref() == Some(*process)
                && value.mount_label.as_deref() == Some(*mount)
        }
    };
    let capabilities = matches!(kind, Kind::Sftp | Kind::Net2FtpSftp);
    if !config
        .user
        .as_deref()
        .is_some_and(|v| expected_user.contains(&v))
        || host.readonly_rootfs != Some(true)
        || host.privileged != Some(false)
        || host.cap_drop.as_deref() != Some(&["ALL".to_owned()][..])
        || !same_set(
            host.cap_add
                .as_ref()
                .into_iter()
                .flatten()
                .map(String::as_str),
            if capabilities { CAPS } else { &[] },
        )
        || host.security_opt.as_deref() != Some(&["no-new-privileges:true".to_owned()][..])
        || !lsm
        || host.cgroupns_mode != Some(HostConfigCgroupnsModeEnum::PRIVATE)
        || host.ipc_mode.as_deref() != Some("private")
        || !blank(&host.pid_mode)
        || !blank(&host.uts_mode)
        || !blank(&host.userns_mode)
        || host.runtime.as_deref() != Some("runc")
        || !empty(&host.devices)
        || !empty(&host.device_requests)
        || !empty(&host.device_cgroup_rules)
        || !empty(&host.group_add)
        || host.sysctls.as_ref().is_some_and(|v| !v.is_empty())
        || host.oom_kill_disable == Some(true)
        || host.oom_score_adj.unwrap_or(0) < 0
        || host.cpu_realtime_period.unwrap_or(0) != 0
        || host.cpu_realtime_runtime.unwrap_or(0) != 0
        || !contains_paths(&host.masked_paths, MASKED)
        || !contains_paths(&host.readonly_paths, READONLY)
    {
        return Err(CompanionError::Isolation);
    }
    if config.env.as_ref().is_some_and(|env| env.len() > 128) {
        return Err(CompanionError::Command);
    }
    let env = config
        .env
        .as_ref()
        .map(|v| v.iter().map(String::as_str).collect::<Vec<_>>())
        .unwrap_or_default();
    if !strings_equal(&config.entrypoint, policy.expected_image_entrypoint)
        || !strings_equal(&config.cmd, policy.expected_image_command)
        || !environment_valid(&env)
        || !same_set(env.iter().copied(), policy.expected_environment)
    {
        return Err(CompanionError::Command);
    }
    // These role variables are never permitted to refer to another project.
    let role_env = match kind {
        Kind::Net2FtpApp => Some(format!("PROJECT_PATH=/_net2ftp/{project}")),
        Kind::Net2FtpGateway => Some(format!("PROJECT_ID={project}")),
        _ => None,
    };
    if role_env
        .as_ref()
        .is_some_and(|v| !env.contains(&v.as_str()))
        || (kind == Kind::Sftp && !env.iter().any(|v| v.starts_with("PUBLIC_KEY=")))
    {
        return Err(CompanionError::Command);
    }
    if host.restart_policy.as_ref().is_none_or(|v| {
        v.name != Some(RestartPolicyNameEnum::NO) || v.maximum_retry_count.unwrap_or(0) != 0
    }) || host.auto_remove != Some(false)
    {
        return Err(CompanionError::Restart);
    }
    let mut binds = Vec::new();
    let mut mounts = Vec::new();
    if capabilities {
        let volume_name = format!(
            "zh-{}-{project}",
            if kind == Kind::Sftp {
                "sshkeys"
            } else {
                "n2f-keys"
            }
        );
        let keys = path(policy.key_volume_mountpoint.ok_or(CompanionError::Policy)?)
            .ok_or(CompanionError::Policy)?;
        let keys_path = policy.key_volume_mountpoint.ok_or(CompanionError::Policy)?;
        if keys_path.file_name().and_then(|v| v.to_str()) != Some("_data")
            || keys_path
                .parent()
                .and_then(Path::file_name)
                .and_then(|v| v.to_str())
                != Some(volume_name.as_str())
        {
            return Err(CompanionError::Policy);
        }
        binds.push(format!("{root}/{project}:/srv/files:rw"));
        binds.push(format!("{volume_name}:/keys"));
        mounts.push(ExpectedMount {
            typ: "bind",
            source: format!("{root}/{project}"),
            destination: "/srv/files",
            mode: "rw",
            writable: true,
            name: None,
        });
        mounts.push(ExpectedMount {
            typ: "volume",
            source: keys.to_owned(),
            destination: "/keys",
            mode: "",
            writable: true,
            name: Some(volume_name),
        });
    } else if policy.key_volume_mountpoint.is_some() {
        return Err(CompanionError::Policy);
    }
    if matches!(kind, Kind::Net2FtpApp | Kind::Net2FtpSftp) {
        let secret = format!("{secrets}/{project}/sftp-password");
        binds.push(format!("{secret}:/run/secrets/sftp-password:ro"));
        mounts.push(ExpectedMount {
            typ: "bind",
            source: secret,
            destination: "/run/secrets/sftp-password",
            mode: "ro",
            writable: false,
            name: None,
        });
    }
    let tmpfs: &[(&str, &str)] = match kind {
        Kind::Sftp => &[("/tmp", "rw,nosuid,nodev,noexec,size=8m")],
        Kind::Net2FtpSftp => &[
            ("/tmp", "rw,nosuid,nodev,noexec,size=8m"),
            ("/run/sshd", "rw,nosuid,nodev,noexec,size=1m"),
            ("/run/auth", "rw,nosuid,nodev,noexec,size=1m,mode=700"),
        ],
        Kind::Net2FtpApp => &[
            ("/tmp", "rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82"),
            (
                "/var/www/html/temp",
                "rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82",
            ),
            (
                "/var/www/html/logs",
                "rw,nosuid,nodev,noexec,size=4m,uid=82,gid=82",
            ),
        ],
        Kind::Net2FtpGateway => &[("/tmp", "rw,nosuid,nodev,noexec,size=8m,uid=101,gid=101")],
        Kind::Project => unreachable!(),
    };
    let actual_tmp = host.tmpfs.as_ref().ok_or(CompanionError::Mounts)?;
    let expected_binds = binds.iter().map(String::as_str).collect::<Vec<_>>();
    if !same_set(
        host.binds
            .as_ref()
            .into_iter()
            .flatten()
            .map(String::as_str),
        &expected_binds,
    ) || !empty(&host.mounts)
        || !empty(&host.volumes_from)
        || !empty(&config.volumes)
        || !blank(&host.volume_driver)
        || !blank(&host.container_id_file)
        || actual_tmp.len() != tmpfs.len()
        || tmpfs
            .iter()
            .any(|(path, options)| actual_tmp.get(*path).map(String::as_str) != Some(*options))
    {
        return Err(CompanionError::Mounts);
    }
    let actual_mounts = value.mounts.as_ref().ok_or(CompanionError::Mounts)?;
    let mut seen = HashSet::new();
    for mount in actual_mounts {
        let destination = mount.destination.as_deref().ok_or(CompanionError::Mounts)?;
        if !seen.insert(destination) {
            return Err(CompanionError::Mounts);
        }
        if mount.typ.as_deref() == Some("tmpfs") {
            let options = tmpfs
                .iter()
                .find(|(path, _)| *path == destination)
                .map(|(_, options)| *options)
                .ok_or(CompanionError::Mounts)?;
            if !blank(&mount.source)
                || !blank(&mount.name)
                || !blank(&mount.driver)
                || mount.rw != Some(true)
                || !blank(&mount.propagation)
                || !(blank(&mount.mode) || mount.mode.as_deref() == Some(options))
            {
                return Err(CompanionError::Mounts);
            }
        } else {
            let expected = mounts
                .iter()
                .find(|v| v.destination == destination)
                .ok_or(CompanionError::Mounts)?;
            // The Linux daemon supplies "z" for a legacy named-volume Bind
            // with omitted mode. On an AppArmor-only container without SELinux
            // labels that marker has no relabel effect. Keep exact Bind syntax
            // and every source/name/driver/RW/propagation check; never infer or
            // relax SELinux MCS policy, or permit explicit tenant relabel flags.
            let daemon_volume_mode = expected.typ == "volume"
                && expected.mode.is_empty()
                && matches!(&policy.lsm, LsmExpectation::AppArmor(_))
                && blank(&value.process_label)
                && blank(&value.mount_label)
                && mount.mode.as_deref() == Some("z");
            if mount.typ.as_deref() != Some(expected.typ)
                || mount.source.as_deref() != Some(expected.source.as_str())
                || mount.rw != Some(expected.writable)
                || !(mount.mode.as_deref() == Some(expected.mode) || daemon_volume_mode)
                || mount.name.as_deref() != expected.name.as_deref()
                || (expected.typ == "bind"
                    && (!blank(&mount.driver) || mount.propagation.as_deref() != Some("rprivate")))
                || (expected.typ == "volume"
                    && (mount.driver.as_deref() != Some("local") || !blank(&mount.propagation)))
            {
                return Err(CompanionError::Mounts);
            }
        }
    }
    if mounts.iter().any(|m| !seen.contains(m.destination)) {
        return Err(CompanionError::Mounts);
    }
    let private = format!("zh-n2f-{project}");
    let ingress = format!("zh-n2f-in-{project}");
    let expected_network_names = match kind {
        Kind::Sftp => {
            if policy.networks.len() != 1
                || !matches!(policy.networks[0].name, "zawertun-sftp" | "zawertun-egress")
            {
                return Err(CompanionError::Policy);
            }
            vec![policy.networks[0].name]
        }
        Kind::Net2FtpApp | Kind::Net2FtpSftp => vec![private.as_str()],
        Kind::Net2FtpGateway => vec![private.as_str(), ingress.as_str()],
        Kind::Project => unreachable!(),
    };
    if policy
        .networks
        .iter()
        .map(|network| network.id)
        .collect::<HashSet<_>>()
        .len()
        != policy.networks.len()
    {
        return Err(CompanionError::Policy);
    }
    if !same_set(
        policy.networks.iter().map(|v| v.name),
        &expected_network_names,
    ) || policy.networks.iter().any(|v| !full_id(v.id))
    {
        return Err(CompanionError::Policy);
    }
    let mode = match kind {
        Kind::Sftp => policy.networks[0].name,
        Kind::Net2FtpApp | Kind::Net2FtpSftp => "none",
        Kind::Net2FtpGateway => ingress.as_str(),
        Kind::Project => unreachable!(),
    };
    let settings = value
        .network_settings
        .as_ref()
        .ok_or(CompanionError::Network)?;
    let attached = settings.networks.as_ref().ok_or(CompanionError::Network)?;
    if host.network_mode.as_deref() != Some(mode)
        || host.publish_all_ports != Some(false)
        || !empty(&host.links)
        || !empty(&host.extra_hosts)
        || attached.len() != policy.networks.len()
        || policy
            .networks
            .iter()
            .any(|net| attached.get(net.name).and_then(|v| v.network_id.as_deref()) != Some(net.id))
    {
        return Err(CompanionError::Network);
    }
    let expected_port = if kind == Kind::Sftp {
        Some(
            policy
                .native_sftp_port
                .filter(|p| *p >= 1024)
                .ok_or(CompanionError::Policy)?
                .to_string(),
        )
    } else {
        if policy.native_sftp_port.is_some() {
            return Err(CompanionError::Policy);
        }
        None
    };
    if let Some(port) = expected_port {
        let bindings = host.port_bindings.as_ref().ok_or(CompanionError::Network)?;
        let binding = bindings
            .get("2222/tcp")
            .and_then(|v| v.as_ref())
            .ok_or(CompanionError::Network)?;
        if bindings.len() != 1
            || binding.len() != 1
            || binding[0].host_ip.as_deref() != Some("127.0.0.1")
            || binding[0].host_port.as_deref() != Some(port.as_str())
        {
            return Err(CompanionError::Network);
        }
        let published = settings.ports.as_ref().ok_or(CompanionError::Network)?;
        for (name, values) in published {
            if let Some(values) = values {
                if name != "2222/tcp"
                    || values.len() != 1
                    || values[0].host_ip.as_deref() != Some("127.0.0.1")
                    || values[0].host_port.as_deref() != Some(port.as_str())
                {
                    return Err(CompanionError::Network);
                }
            }
        }
        if running
            && published
                .get("2222/tcp")
                .is_none_or(|v| v.as_ref().is_none_or(Vec::is_empty))
        {
            return Err(CompanionError::Network);
        }
    } else if host.port_bindings.as_ref().is_some_and(|v| !v.is_empty())
        || settings.ports.as_ref().is_some_and(|v| {
            v.values()
                .any(|v| v.as_ref().is_some_and(|v| !v.is_empty()))
        })
    {
        return Err(CompanionError::Network);
    }
    let log = host.log_config.as_ref().ok_or(CompanionError::Logs)?;
    let opts = log.config.as_ref().ok_or(CompanionError::Logs)?;
    if log.typ.as_deref() != Some("json-file")
        || opts.len() != 2
        || opts.get("max-size").map(String::as_str) != Some("5m")
        || opts.get("max-file").map(String::as_str) != Some("2")
    {
        return Err(CompanionError::Logs);
    }
    Ok(VerifiedCompanion {
        container_id: id.to_owned(),
        project,
        owner,
        kind,
        request: Request {
            resource: ResourceId {
                project: *project.as_bytes(),
                kind,
            },
            memory_bytes: memory,
            cpu_millis: cpu / 1_000_000 + u64::from(cpu % 1_000_000 != 0),
        },
        running,
        pids_limit: pids,
    })
}
