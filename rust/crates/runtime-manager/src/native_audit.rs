//! Native SFTP metadata audit, never writer readiness or host attestation.
//! All expected secrets/commands come from PostgreSQL and an independently
//! approved immutable image, not the container being checked.
use crate::{
    companion_profile::{
        verify_companion_configuration, CompanionError, CompanionPolicy, ExpectedNetwork,
    },
    discovery::{ManagedRole, UnverifiedInventory},
    fleet_profile::{verify_native_network, verify_volume, TrustedCompanion},
    php_profile::LsmExpectation,
};
use bollard::models::{ContainerInspectResponse, ImageInspect};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use zawertun_resource_policy::reservations::Kind;
use zawertun_runtime_store::sftp::NativeSftpRecord;

pub struct NativeAuditConfig<'a> {
    pub image_id: &'a str,
    pub apparmor_profile: &'a str,
    pub projects_root: &'a Path,
    pub secrets_root: &'a Path,
}
#[derive(Debug, PartialEq, Eq)]
pub enum NativeAuditError {
    Limit,
    Identity,
    Image,
    Environment,
    UnsupportedNetwork,
    AccountState,
    Profile(CompanionError),
    Volume,
    Network,
    Changed,
}
#[derive(Debug, PartialEq, Eq)]
pub struct NativeAuditSummary {
    pub projects: usize,
    pub running: usize,
}

/// Audits every discovered native SFTP container, including stopped/orphaned
/// ones. Other roles remain explicitly unverified; this cannot yield VerifiedFleet.
pub fn verify_native_snapshot(
    inventory: &UnverifiedInventory,
    records: &[NativeSftpRecord],
    image: &ImageInspect,
    config: &NativeAuditConfig<'_>,
) -> Result<NativeAuditSummary, NativeAuditError> {
    if records.len() > 300 {
        return Err(NativeAuditError::Limit);
    }
    if image.id.as_deref() != Some(config.image_id) {
        return Err(NativeAuditError::Image);
    }
    let defaults = image.config.as_ref().ok_or(NativeAuditError::Image)?;
    let entrypoint = defaults
        .entrypoint
        .as_deref()
        .unwrap_or_default()
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    let command = defaults
        .cmd
        .as_deref()
        .unwrap_or_default()
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>();
    let mut environment = BTreeMap::new();
    for value in defaults.env.as_ref().into_iter().flatten() {
        let (key, value) = value.split_once('=').ok_or(NativeAuditError::Environment)?;
        if environment
            .insert(key.to_owned(), value.to_owned())
            .is_some()
        {
            return Err(NativeAuditError::Environment);
        }
    }
    let native = inventory
        .containers()
        .iter()
        .filter(|(_, container)| container.role == ManagedRole::Sftp)
        .collect::<BTreeMap<_, _>>();
    if native.len() != records.len() {
        return Err(NativeAuditError::Identity);
    }
    let mut seen = BTreeSet::new();
    let mut network_id = None;
    let mut peers = BTreeMap::new();
    let mut running = 0;
    for record in records {
        if !seen.insert(record.project) || record.image_id != config.image_id {
            return Err(NativeAuditError::Identity);
        }
        // Legacy egress is not an isolated native SFTP deployment.
        if record.network_name != "zawertun-sftp" {
            return Err(NativeAuditError::UnsupportedNetwork);
        }
        if network_id
            .as_ref()
            .is_some_and(|id| *id != record.network_id)
        {
            return Err(NativeAuditError::Network);
        }
        network_id = Some(record.network_id.clone());
        let raw = native
            .get(&record.container_id)
            .ok_or(NativeAuditError::Identity)?;
        if raw.project != record.project {
            return Err(NativeAuditError::Identity);
        }
        let mut env = environment.clone();
        env.insert("PUBLIC_KEY".into(), record.public_key.clone());
        let env = env
            .into_iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect::<Vec<_>>();
        let env = env.iter().map(String::as_str).collect::<Vec<_>>();
        let networks = [ExpectedNetwork {
            name: "zawertun-sftp",
            id: &record.network_id,
        }];
        let volume_name = format!("zh-sshkeys-{}", record.project);
        let volume = inventory
            .volumes()
            .get(&volume_name)
            .ok_or(NativeAuditError::Volume)?;
        let policy = CompanionPolicy {
            projects_root: config.projects_root,
            secrets_root: config.secrets_root,
            image_id: config.image_id,
            lsm: LsmExpectation::AppArmor(config.apparmor_profile),
            networks: &networks,
            key_volume_mountpoint: Some(Path::new(&volume.mountpoint)),
            native_sftp_port: Some(record.port),
            expected_image_entrypoint: &entrypoint,
            expected_image_command: &command,
            expected_environment: &env,
        };
        let verified =
            verify_companion_configuration(&raw.inspect, record.project, record.owner, &policy)
                .map_err(NativeAuditError::Profile)?;
        if verified.running && (!record.eligible || record.status != "running") {
            return Err(NativeAuditError::AccountState);
        }
        verify_volume(
            volume,
            &TrustedCompanion {
                id: &record.container_id,
                kind: Kind::Sftp,
                policy,
            },
            record.project,
            record.owner,
        )
        .map_err(|_| NativeAuditError::Volume)?;
        if verified.running {
            running += 1;
            peers.insert(
                record.container_id.clone(),
                format!("zh-sftp-{}", record.project),
            );
        }
    }
    if let Some(id) = network_id {
        let network = inventory
            .networks()
            .get(&id)
            .ok_or(NativeAuditError::Network)?;
        if network.id.as_deref() != Some(&id) {
            return Err(NativeAuditError::Identity);
        }
        verify_native_network(network, &peers).map_err(|_| NativeAuditError::Network)?;
    }
    Ok(NativeAuditSummary {
        projects: records.len(),
        running,
    })
}

// Mounts is runtime metadata, not ordered command/configuration input. The
// daemon may enumerate its mount map in a different order. Preserve every
// element and all fields (including duplicates). ExposedPorts is a Docker JSON
// object which Bollard deserializes by draining a randomized HashMap into a Vec;
// only that map's key order is also normalized. Never sort command/Env/bind lists.
pub(crate) fn same_container_metadata(
    left: &ContainerInspectResponse,
    right: &ContainerInspectResponse,
) -> bool {
    let mut left = left.clone();
    let mut right = right.clone();
    for value in [&mut left, &mut right] {
        if let Some(mounts) = value.mounts.as_mut() {
            mounts.sort_by(|a, b| a.destination.cmp(&b.destination));
        }
        if let Some(ports) = value
            .config
            .as_mut()
            .and_then(|config| config.exposed_ports.as_mut())
        {
            ports.sort();
        }
    }
    left == right
}

/// A second complete discovery detects live metadata drift. Stable observations
/// still cannot prove exclusive ownership or replace independent recovery.
pub fn unchanged_native_inventory(
    first: &UnverifiedInventory,
    second: &UnverifiedInventory,
    records: &[NativeSftpRecord],
) -> Result<(), NativeAuditError> {
    let ids = |inventory: &UnverifiedInventory| {
        inventory
            .containers()
            .iter()
            .filter(|(_, value)| value.role == ManagedRole::Sftp)
            .map(|(id, _)| id.clone())
            .collect::<BTreeSet<_>>()
    };
    if ids(first) != ids(second) {
        return Err(NativeAuditError::Changed);
    }
    for record in records {
        let a = first
            .containers()
            .get(&record.container_id)
            .ok_or(NativeAuditError::Changed)?;
        let b = second
            .containers()
            .get(&record.container_id)
            .ok_or(NativeAuditError::Changed)?;
        let volume = format!("zh-sshkeys-{}", record.project);
        if !same_container_metadata(&a.inspect, &b.inspect)
            || first.networks().get(&record.network_id) != second.networks().get(&record.network_id)
            || first.volumes().get(&volume) != second.volumes().get(&volume)
        {
            return Err(NativeAuditError::Changed);
        }
    }
    Ok(())
}

#[cfg(test)]
mod metadata_tests {
    use super::*;
    use bollard::models::ContainerConfig;

    #[test]
    fn exposed_port_object_order_does_not_create_false_drift() {
        let left = ContainerInspectResponse {
            config: Some(ContainerConfig {
                exposed_ports: Some(vec!["9000/tcp".into(), "8080/tcp".into()]),
                cmd: Some(vec!["/bin/sh".into(), "-c".into(), "exec nginx".into()]),
                ..Default::default()
            }),
            ..Default::default()
        };
        let mut reordered = left.clone();
        reordered
            .config
            .as_mut()
            .unwrap()
            .exposed_ports
            .as_mut()
            .unwrap()
            .reverse();
        assert!(same_container_metadata(&left, &reordered));
        for extra in ["80/tcp", "9000/tcp"] {
            let mut changed = reordered.clone();
            changed
                .config
                .as_mut()
                .unwrap()
                .exposed_ports
                .as_mut()
                .unwrap()
                .push(extra.into());
            assert!(!same_container_metadata(&left, &changed));
        }
        reordered
            .config
            .as_mut()
            .unwrap()
            .cmd
            .as_mut()
            .unwrap()
            .reverse();
        assert!(!same_container_metadata(&left, &reordered));
    }
}
