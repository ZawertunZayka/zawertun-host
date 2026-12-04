//! Pure verification of an already-created per-project Docker network.
//!
//! Membership is an exact trusted snapshot, not an allowlist that permits missing
//! peers. The project endpoint and every infrastructure endpoint must be pinned
//! independently before this check. Docker flags must be explicit, including
//! false ingress/attachable/config-only flags; missing inspect data fails closed.
//! This neither configures networking nor proves host/firewall isolation:
//! `Internal=true` does not by itself prohibit access to the host gateway.
use bollard::models::NetworkInspect;
use std::collections::HashSet;
use uuid::Uuid;

const MAX_ENDPOINTS: usize = 16;

#[derive(Debug, PartialEq, Eq)]
pub enum NetworkProfileError {
    InvalidPolicy,
    Identity,
    Isolation,
    Options,
    Membership,
}

#[derive(Debug, PartialEq, Eq)]
pub struct VerifiedNetworkProfile {
    pub project: Uuid,
    pub network_id: String,
    pub endpoint_count: usize,
}

fn full_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// Input identities and membership come from trusted complete startup inventory,
/// never from a tenant request, labels alone or this same network response.
/// `project_attached` comes from independently reconciled runtime state. A
/// stopped/sleeping container can have no live network endpoint; false requires
/// its absence, rather than silently accepting either topology. The caller must
/// not guess this flag from the network response being checked.
pub fn verify_network_profile(
    value: &NetworkInspect,
    project: Uuid,
    expected_network_id: &str,
    project_container_id: &str,
    project_attached: bool,
    infrastructure_container_ids: &[&str],
) -> Result<VerifiedNetworkProfile, NetworkProfileError> {
    if project.is_nil()
        || !full_id(expected_network_id)
        || !full_id(project_container_id)
        || infrastructure_container_ids.len() >= MAX_ENDPOINTS
    {
        return Err(NetworkProfileError::InvalidPolicy);
    }
    let mut expected = HashSet::with_capacity(infrastructure_container_ids.len() + 1);
    if project_attached {
        expected.insert(project_container_id);
    }
    for &id in infrastructure_container_ids {
        if !full_id(id) || id == project_container_id || !expected.insert(id) {
            return Err(NetworkProfileError::InvalidPolicy);
        }
    }
    if value.id.as_deref() != Some(expected_network_id)
        || value.name.as_deref() != Some(format!("zh-net-{project}").as_str())
        || value
            .labels
            .as_ref()
            .and_then(|labels| labels.get("zawertun.project"))
            .map(String::as_str)
            != Some(project.to_string().as_str())
    {
        return Err(NetworkProfileError::Identity);
    }
    if value.internal != Some(true)
        || value.driver.as_deref() != Some("bridge")
        || value.scope.as_deref() != Some("local")
        || value.ingress != Some(false)
        || value.attachable != Some(false)
        || value.config_only != Some(false)
        || value
            .config_from
            .as_ref()
            .and_then(|config| config.network.as_deref())
            .is_some_and(|network| !network.is_empty())
        || value.peers.as_ref().is_some_and(|peers| !peers.is_empty())
        || value
            .services
            .as_ref()
            .is_some_and(|services| !services.is_empty())
    {
        return Err(NetworkProfileError::Isolation);
    }
    let options = value.options.as_ref().ok_or(NetworkProfileError::Options)?;
    let bridge = format!("zh{}", &project.simple().to_string()[..10]);
    if options.len() != 1
        || options
            .get("com.docker.network.bridge.name")
            .map(String::as_str)
            != Some(bridge.as_str())
    {
        return Err(NetworkProfileError::Options);
    }
    let containers = value
        .containers
        .as_ref()
        .ok_or(NetworkProfileError::Membership)?;
    if containers.len() > MAX_ENDPOINTS || containers.len() != expected.len() {
        return Err(NetworkProfileError::Membership);
    }
    let project_name = format!("zh-p-{project}");
    for (id, endpoint) in containers {
        let name = endpoint
            .name
            .as_deref()
            .ok_or(NetworkProfileError::Membership)?;
        if !full_id(id)
            || !expected.contains(id.as_str())
            || name.is_empty()
            || name.len() > 255
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
            || (id == project_container_id && name != project_name)
        {
            return Err(NetworkProfileError::Membership);
        }
    }
    Ok(VerifiedNetworkProfile {
        project,
        network_id: expected_network_id.to_owned(),
        endpoint_count: containers.len(),
    })
}
