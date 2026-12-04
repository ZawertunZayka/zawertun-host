//! Pure verification of a project's identity and actual Docker resource limits.
//!
//! This is only a resource-profile building block, NOT an activation-ready
//! inventory. It does not validate mounts, networks, capabilities, seccomp,
//! restart policy, effective cgroups, discovery completeness or writer handoff.
//! Those checks are required before passing profiles to the budget adapter.
//! Future mutations must address the returned immutable ID, never its old name.
use crate::budget::VerifiedProject;
use bollard::models::{ContainerInspectResponse, ContainerStateStatusEnum};
use uuid::Uuid;
use zawertun_resource_policy::reservations::{Kind, Request, ResourceId};

/// Trusted policy ceilings, not request parameters or Docker label values.
#[derive(Clone, Copy)]
pub struct ResourceCeilings {
    pub memory_bytes: u64,
    pub nano_cpus: u64,
    pub pids: u64,
}

pub struct VerifiedResourceProfile {
    pub container_id: String,
    pub project: VerifiedProject,
    pub pids_limit: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ProfileError {
    InvalidPolicy,
    Identity,
    State,
    Resources,
}

pub fn verify_resource_profile(
    value: &ContainerInspectResponse,
    project: Uuid,
    owner: Uuid,
    ceilings: ResourceCeilings,
) -> Result<VerifiedResourceProfile, ProfileError> {
    if ceilings.memory_bytes == 0 || ceilings.nano_cpus == 0 || ceilings.pids == 0 {
        return Err(ProfileError::InvalidPolicy);
    }
    if project.is_nil() || owner.is_nil() {
        return Err(ProfileError::Identity);
    }
    let container_id = value.id.as_deref().ok_or(ProfileError::Identity)?;
    if container_id.len() != 64
        || !container_id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        || value.name.as_deref() != Some(format!("/zh-p-{project}").as_str())
    {
        return Err(ProfileError::Identity);
    }
    let labels = value
        .config
        .as_ref()
        .and_then(|config| config.labels.as_ref())
        .ok_or(ProfileError::Identity)?;
    if labels.get("zawertun.project").map(String::as_str) != Some(project.to_string().as_str())
        || labels.get("zawertun.owner").map(String::as_str) != Some(owner.to_string().as_str())
    {
        return Err(ProfileError::Identity);
    }
    let state = value.state.as_ref().ok_or(ProfileError::State)?;
    if state.paused != Some(false) || state.restarting != Some(false) || state.dead != Some(false) {
        return Err(ProfileError::State);
    }
    let running = match (state.status, state.running) {
        (Some(ContainerStateStatusEnum::RUNNING), Some(true)) => true,
        (
            Some(ContainerStateStatusEnum::CREATED | ContainerStateStatusEnum::EXITED),
            Some(false),
        ) => false,
        _ => return Err(ProfileError::State),
    };
    let host = value.host_config.as_ref().ok_or(ProfileError::Resources)?;
    let positive = |number: Option<i64>| {
        number
            .and_then(|number| u64::try_from(number).ok())
            .filter(|number| *number > 0)
            .ok_or(ProfileError::Resources)
    };
    let memory = positive(host.memory)?;
    let nano_cpus = positive(host.nano_cpus)?;
    let pids = positive(host.pids_limit)?;
    if memory > ceilings.memory_bytes
        || host.memory_swap != host.memory
        || nano_cpus > ceilings.nano_cpus
        || pids > ceilings.pids
    {
        return Err(ProfileError::Resources);
    }
    // Round up: fractional milli-CPU must never be under-reserved. Division
    // before addition remains safe even for the maximum signed Docker value.
    let cpu_millis = nano_cpus / 1_000_000 + u64::from(nano_cpus % 1_000_000 != 0);
    Ok(VerifiedResourceProfile {
        container_id: container_id.to_owned(),
        project: VerifiedProject {
            project,
            owner,
            request: Request {
                resource: ResourceId {
                    project: *project.as_bytes(),
                    kind: Kind::Project,
                },
                memory_bytes: memory,
                cpu_millis,
            },
            running,
        },
        pids_limit: pids,
    })
}
