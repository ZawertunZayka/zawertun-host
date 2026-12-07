//! Bind completed raw container discovery to trusted PostgreSQL/deployment policy.
//!
//! This validates the entire *discovered container reference graph*. Discovery
//! does not enumerate unreferenced orphan networks/volumes. It is not proof of
//! image provenance, host firewall/LSM/cgroups/filesystem enforcement or session
//! quiescence. Policies must be independently derived from approved immutable
//! images, PostgreSQL ownership/type and deployment configuration, never the
//! container metadata being checked. Static legacy containers are not PHP merely
//! because their names use zh-p: trusted project type must be checked upstream.
use crate::{
    companion_profile::{
        verify_companion_configuration, CompanionError, CompanionPolicy, VerifiedCompanion,
    },
    discovery::{ManagedRole, UnverifiedInventory},
    inventory::VerifiedResourceProfile,
    network_profile::verify_network_profile,
    php_profile::{verify_php_configuration, PhpPolicy, PhpProfileError},
};
use bollard::models::{NetworkInspect, Volume, VolumeScopeEnum};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use uuid::Uuid;
use zawertun_resource_policy::reservations::Kind;

pub struct TrustedCompanion<'a> {
    pub id: &'a str,
    pub kind: Kind,
    pub policy: CompanionPolicy<'a>,
}
pub struct TrustedProject<'a> {
    pub project: Uuid,
    pub owner: Uuid,
    pub container_id: &'a str,
    pub php: PhpPolicy<'a>,
    /// Independently pinned zh-caddy/zh-mariadb IDs; at most two.
    pub php_infrastructure_ids: &'a [&'a str],
    /// Independently pinned zh-caddy only, at most one; not the PHP database.
    pub net2ftp_ingress_ids: &'a [&'a str],
    pub companions: Vec<TrustedCompanion<'a>>,
}

pub struct VerifiedFleet {
    projects: Vec<VerifiedResourceProfile>,
    companions: Vec<VerifiedCompanion>,
}
impl VerifiedFleet {
    pub fn projects(&self) -> &[VerifiedResourceProfile] {
        &self.projects
    }
    pub fn companions(&self) -> &[VerifiedCompanion] {
        &self.companions
    }
    pub fn into_parts(self) -> (Vec<VerifiedResourceProfile>, Vec<VerifiedCompanion>) {
        (self.projects, self.companions)
    }
}
#[derive(Debug, PartialEq, Eq)]
pub enum FleetError {
    Policy,
    Inventory,
    Identity,
    Php(PhpProfileError),
    Companion(CompanionError),
    Network,
    Volume,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum NetworkUse {
    Php(Uuid),
    Private(Uuid),
    Ingress(Uuid),
    Native,
}
fn id(v: &str) -> bool {
    v.len() == 64
        && v.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn role(kind: Kind) -> Option<ManagedRole> {
    match kind {
        Kind::Sftp => Some(ManagedRole::Sftp),
        Kind::Net2FtpApp => Some(ManagedRole::Net2FtpApp),
        Kind::Net2FtpSftp => Some(ManagedRole::Net2FtpSftp),
        Kind::Net2FtpGateway => Some(ManagedRole::Net2FtpGateway),
        Kind::Project => None,
    }
}
fn insert_network(
    map: &mut BTreeMap<String, NetworkUse>,
    id: &str,
    usage: NetworkUse,
) -> Result<(), FleetError> {
    if let Some(old) = map.insert(id.to_owned(), usage) {
        if old != usage {
            return Err(FleetError::Policy);
        }
    }
    Ok(())
}
fn network_base(value: &NetworkInspect, internal: bool) -> bool {
    value.internal == Some(internal)
        && value.driver.as_deref() == Some("bridge")
        && value.scope.as_deref() == Some("local")
        && value.ingress == Some(false)
        && value.attachable == Some(false)
        && value.config_only == Some(false)
        && value
            .config_from
            .as_ref()
            .and_then(|v| v.network.as_deref())
            .is_none_or(str::is_empty)
        && value.peers.as_ref().is_none_or(Vec::is_empty)
        && value.services.as_ref().is_none_or(|v| v.is_empty())
}
fn endpoint_members(
    value: &NetworkInspect,
    expected: &BTreeMap<String, String>,
) -> Result<(), FleetError> {
    let actual = value.containers.as_ref().ok_or(FleetError::Network)?;
    if actual.len() > 10000 || actual.len() != expected.len() {
        return Err(FleetError::Network);
    }
    for (key, endpoint) in actual {
        if !id(key) || endpoint.name.as_ref() != expected.get(key) {
            return Err(FleetError::Network);
        }
    }
    Ok(())
}
/// Reuse the exact native-network policy for a read-only audit. The caller
/// must separately pin the immutable network ID and provide the complete set of
/// independently verified running native-SFTP endpoints. This is configuration
/// validation, not host firewall attestation or a writer-readiness proof.
pub(crate) fn verify_native_network(
    network: &NetworkInspect,
    expected: &BTreeMap<String, String>,
) -> Result<(), FleetError> {
    let options = network.options.as_ref().ok_or(FleetError::Network)?;
    if !network_base(network, false)
        || network.name.as_deref() != Some("zawertun-sftp")
        || options.len() != 2
        || options
            .get("com.docker.network.bridge.name")
            .map(String::as_str)
            != Some("zh-sftp")
        || options
            .get("com.docker.network.bridge.enable_icc")
            .map(String::as_str)
            != Some("false")
        || network.labels.as_ref().is_some_and(|l| {
            ["zawertun.project", "zawertun.owner", "zawertun.net2ftp"]
                .iter()
                .any(|key| l.contains_key(*key))
        })
    {
        return Err(FleetError::Network);
    }
    endpoint_members(network, expected)
}

fn add_infrastructure(
    value: &NetworkInspect,
    expected: &mut BTreeMap<String, String>,
    ids: &[&str],
    names: &[&str],
) -> Result<(), FleetError> {
    let endpoints = value.containers.as_ref().ok_or(FleetError::Network)?;
    let mut seen_names = HashSet::new();
    for &key in ids {
        let name = endpoints
            .get(key)
            .and_then(|v| v.name.as_deref())
            .ok_or(FleetError::Network)?;
        if !names.contains(&name)
            || !seen_names.insert(name)
            || expected.insert(key.to_owned(), name.to_owned()).is_some()
        {
            return Err(FleetError::Network);
        }
    }
    Ok(())
}
fn project_network(
    value: &NetworkInspect,
    project: Uuid,
    owner: Uuid,
    purpose: &str,
    infra: &[&str],
    companions: &[VerifiedCompanion],
) -> Result<(), FleetError> {
    let (prefix, bridge) = if purpose == "private" {
        ("zh-n2f-", "zhnp")
    } else {
        ("zh-n2f-in-", "zhni")
    };
    let labels = value.labels.as_ref().ok_or(FleetError::Network)?;
    let options = value.options.as_ref().ok_or(FleetError::Network)?;
    if !network_base(value, true)
        || value.name.as_deref() != Some(format!("{prefix}{project}").as_str())
        || labels.get("zawertun.project").map(String::as_str) != Some(project.to_string().as_str())
        || labels.get("zawertun.net2ftp").map(String::as_str) != Some(purpose)
        || labels
            .get("zawertun.owner")
            .is_some_and(|v| v != &owner.to_string())
        || options.len() != 1
        || options
            .get("com.docker.network.bridge.name")
            .map(String::as_str)
            != Some(format!("{bridge}{}", &project.simple().to_string()[..10]).as_str())
    {
        return Err(FleetError::Network);
    }
    let mut expected = BTreeMap::new();
    for companion in companions
        .iter()
        .filter(|v| v.project == project && v.running)
    {
        let prefix = match companion.kind {
            Kind::Net2FtpApp if purpose == "private" => Some("zh-n2f-"),
            Kind::Net2FtpSftp if purpose == "private" => Some("zh-n2f-sftp-"),
            Kind::Net2FtpGateway => Some("zh-n2f-gateway-"),
            _ => None,
        };
        if let Some(prefix) = prefix {
            expected.insert(companion.container_id.clone(), format!("{prefix}{project}"));
        }
    }
    if purpose == "ingress" {
        add_infrastructure(value, &mut expected, infra, &["zh-caddy"])?;
    }
    endpoint_members(value, &expected)
}
pub(crate) fn verify_volume(
    volume: &Volume,
    spec: &TrustedCompanion<'_>,
    project: Uuid,
    owner: Uuid,
) -> Result<(), FleetError> {
    let native = spec.kind == Kind::Sftp;
    let name = format!(
        "zh-{}-{project}",
        if native { "sshkeys" } else { "n2f-keys" }
    );
    if volume.name != name
        || volume.driver != "local"
        || volume.scope != Some(VolumeScopeEnum::LOCAL)
        || !volume.options.is_empty()
        || volume.cluster_volume.is_some()
        || volume.status.as_ref().is_some_and(|v| !v.is_empty())
        || Some(volume.mountpoint.as_str())
            != spec.policy.key_volume_mountpoint.and_then(|v| v.to_str())
    {
        return Err(FleetError::Volume);
    }
    let label = volume.labels.get("zawertun.project").map(String::as_str);
    if label.is_some_and(|v| v != project.to_string())
        || (!native && label != Some(project.to_string().as_str()))
        || volume
            .labels
            .get("zawertun.owner")
            .is_some_and(|v| v != &owner.to_string())
        || volume.labels.get("zawertun.net2ftp").map(String::as_str)
            != if native { None } else { Some("keys") }
    {
        return Err(FleetError::Volume);
    }
    Ok(())
}

/// Validates ALL containers and references from the completed raw discovery.
/// No operations are issued; output remains metadata rather than host attestation.
pub fn verify_fleet(
    inventory: &UnverifiedInventory,
    policies: Vec<TrustedProject<'_>>,
) -> Result<VerifiedFleet, FleetError> {
    if policies.len() > 10000
        || inventory.containers().len() > 10000
        || inventory.networks().len() > 10000
        || inventory.volumes().len() > 10000
    {
        return Err(FleetError::Policy);
    }
    let mut projects_seen = HashSet::new();
    let mut ids = HashSet::new();
    let mut roles = HashSet::new();
    let mut infra = HashSet::new();
    for project in &policies {
        if project.project.is_nil()
            || project.owner.is_nil()
            || !projects_seen.insert(project.project)
            || !id(project.container_id)
            || !ids.insert(project.container_id)
            || project.companions.len() > 4
            || project.php_infrastructure_ids.len() > 2
            || project.net2ftp_ingress_ids.len() > 1
        {
            return Err(FleetError::Policy);
        }
        for companion in &project.companions {
            if role(companion.kind).is_none()
                || !id(companion.id)
                || !ids.insert(companion.id)
                || !roles.insert((project.project, companion.kind))
            {
                return Err(FleetError::Policy);
            }
        }
        let net2ftp = project
            .companions
            .iter()
            .filter(|v| {
                matches!(
                    v.kind,
                    Kind::Net2FtpApp | Kind::Net2FtpSftp | Kind::Net2FtpGateway
                )
            })
            .count();
        if net2ftp != 0 && net2ftp != 3 {
            return Err(FleetError::Policy);
        }
        if net2ftp == 0 && !project.net2ftp_ingress_ids.is_empty() {
            return Err(FleetError::Policy);
        }
        for list in [project.php_infrastructure_ids, project.net2ftp_ingress_ids] {
            let mut list_ids = HashSet::new();
            for &key in list {
                if !id(key) || !list_ids.insert(key) {
                    return Err(FleetError::Policy);
                }
                infra.insert(key);
            }
        }
    }
    if infra.iter().any(|key| ids.contains(key)) || ids.len() != inventory.containers().len() {
        return Err(FleetError::Inventory);
    }
    if inventory
        .containers()
        .keys()
        .any(|key| !ids.contains(key.as_str()))
    {
        return Err(FleetError::Inventory);
    }
    let mut projects = Vec::new();
    let mut companions = Vec::new();
    let mut used_networks = BTreeMap::new();
    let mut used_volumes = BTreeSet::new();
    for project in &policies {
        let raw = inventory
            .containers()
            .get(project.container_id)
            .ok_or(FleetError::Inventory)?;
        if raw.project != project.project
            || raw.role != ManagedRole::Project
            || raw.inspect.id.as_deref() != Some(project.container_id)
        {
            return Err(FleetError::Identity);
        }
        let php =
            verify_php_configuration(&raw.inspect, project.project, project.owner, &project.php)
                .map_err(FleetError::Php)?;
        let network = inventory
            .networks()
            .get(project.php.network_id)
            .ok_or(FleetError::Network)?;
        verify_network_profile(
            network,
            project.project,
            project.php.network_id,
            project.container_id,
            php.project.running,
            project.php_infrastructure_ids,
        )
        .map_err(|_| FleetError::Network)?;
        if network.labels.as_ref().is_some_and(|l| {
            l.contains_key("zawertun.net2ftp")
                || l.get("zawertun.owner")
                    .is_some_and(|v| v != &project.owner.to_string())
        }) {
            return Err(FleetError::Network);
        }
        let mut php_peers = BTreeMap::new();
        if php.project.running {
            php_peers.insert(
                project.container_id.to_owned(),
                format!("zh-p-{}", project.project),
            );
        }
        add_infrastructure(
            network,
            &mut php_peers,
            project.php_infrastructure_ids,
            &["zh-caddy", "zh-mariadb"],
        )?;
        endpoint_members(network, &php_peers)?;
        insert_network(
            &mut used_networks,
            project.php.network_id,
            NetworkUse::Php(project.project),
        )?;
        projects.push(php);
        for spec in &project.companions {
            let raw = inventory
                .containers()
                .get(spec.id)
                .ok_or(FleetError::Inventory)?;
            if raw.project != project.project
                || Some(raw.role) != role(spec.kind)
                || raw.inspect.id.as_deref() != Some(spec.id)
            {
                return Err(FleetError::Identity);
            }
            let companion = verify_companion_configuration(
                &raw.inspect,
                project.project,
                project.owner,
                &spec.policy,
            )
            .map_err(FleetError::Companion)?;
            if companion.kind != spec.kind || companion.container_id != spec.id {
                return Err(FleetError::Identity);
            }
            for reference in spec.policy.networks {
                let usage = match spec.kind {
                    Kind::Sftp => {
                        if reference.name != "zawertun-sftp" {
                            return Err(FleetError::Network);
                        }
                        NetworkUse::Native
                    }
                    Kind::Net2FtpApp | Kind::Net2FtpSftp => NetworkUse::Private(project.project),
                    Kind::Net2FtpGateway => {
                        if reference.name == format!("zh-n2f-in-{}", project.project) {
                            NetworkUse::Ingress(project.project)
                        } else {
                            NetworkUse::Private(project.project)
                        }
                    }
                    Kind::Project => return Err(FleetError::Policy),
                };
                insert_network(&mut used_networks, reference.id, usage)?;
            }
            if matches!(spec.kind, Kind::Sftp | Kind::Net2FtpSftp) {
                let name = format!(
                    "zh-{}-{}",
                    if spec.kind == Kind::Sftp {
                        "sshkeys"
                    } else {
                        "n2f-keys"
                    },
                    project.project
                );
                if !used_volumes.insert(name.clone()) {
                    return Err(FleetError::Volume);
                }
                let volume = inventory.volumes().get(&name).ok_or(FleetError::Volume)?;
                verify_volume(volume, spec, project.project, project.owner)?;
            }
            companions.push(companion);
        }
    }
    if used_networks.len() != inventory.networks().len()
        || used_volumes.len() != inventory.volumes().len()
    {
        return Err(FleetError::Inventory);
    }
    for (key, usage) in used_networks {
        let network = inventory.networks().get(&key).ok_or(FleetError::Network)?;
        if network.id.as_deref() != Some(key.as_str()) {
            return Err(FleetError::Network);
        }
        match usage {
            NetworkUse::Php(_) => (),
            NetworkUse::Private(project) | NetworkUse::Ingress(project) => {
                let policy = policies
                    .iter()
                    .find(|p| p.project == project)
                    .ok_or(FleetError::Policy)?;
                let purpose = if matches!(usage, NetworkUse::Private(_)) {
                    "private"
                } else {
                    "ingress"
                };
                project_network(
                    network,
                    project,
                    policy.owner,
                    purpose,
                    policy.net2ftp_ingress_ids,
                    &companions,
                )?;
            }
            NetworkUse::Native => {
                let peers = companions
                    .iter()
                    .filter(|p| p.kind == Kind::Sftp && p.running)
                    .map(|p| (p.container_id.clone(), format!("zh-sftp-{}", p.project)))
                    .collect();
                verify_native_network(network, &peers)?;
            }
        }
    }
    Ok(VerifiedFleet {
        projects,
        companions,
    })
}

#[cfg(test)]
mod native_reference_tests {
    use super::*;
    use serde_json::json;

    fn network() -> NetworkInspect {
        serde_json::from_value(json!({
            "Name":"zawertun-sftp", "Driver":"bridge", "Scope":"local",
            "Internal":false, "Ingress":false, "Attachable":false,
            "ConfigOnly":false,
            "Options":{
                "com.docker.network.bridge.name":"zh-sftp",
                "com.docker.network.bridge.enable_icc":"false"
            },
            "Labels":{}, "Containers":{}
        }))
        .unwrap()
    }

    #[test]
    fn native_policy_requires_exact_isolation_options_and_no_project_labels() {
        assert_eq!(verify_native_network(&network(), &BTreeMap::new()), Ok(()));
        let mut value = network();
        value.internal = Some(true);
        assert_eq!(
            verify_native_network(&value, &BTreeMap::new()),
            Err(FleetError::Network)
        );
        let mut value = network();
        value
            .options
            .as_mut()
            .unwrap()
            .insert("additional-option".into(), "value".into());
        assert_eq!(
            verify_native_network(&value, &BTreeMap::new()),
            Err(FleetError::Network)
        );
        for label in ["zawertun.project", "zawertun.owner", "zawertun.net2ftp"] {
            let mut value = network();
            value
                .labels
                .as_mut()
                .unwrap()
                .insert(label.into(), "untrusted".into());
            assert_eq!(
                verify_native_network(&value, &BTreeMap::new()),
                Err(FleetError::Network)
            );
        }
    }

    #[test]
    fn native_policy_requires_complete_exact_endpoint_identity() {
        let id = "a".repeat(64);
        let expected = BTreeMap::from([(id.clone(), "zh-sftp-project".into())]);
        assert_eq!(
            verify_native_network(&network(), &expected),
            Err(FleetError::Network)
        );
        let mut value = network();
        value.containers =
            Some(serde_json::from_value(json!({id.clone():{"Name":"zh-sftp-project"}})).unwrap());
        assert_eq!(verify_native_network(&value, &expected), Ok(()));
        assert_eq!(
            verify_native_network(&value, &BTreeMap::new()),
            Err(FleetError::Network)
        );
        value
            .containers
            .as_mut()
            .unwrap()
            .get_mut(&id)
            .unwrap()
            .name = Some("wrong-name".into());
        assert_eq!(
            verify_native_network(&value, &expected),
            Err(FleetError::Network)
        );
    }
}
