//! Assemble sealed fleet policy from authoritative SQLx records and independent
//! deployment/image pins. No mutation, writer handoff or host attestation occurs
//! here. The caller must fence two discoveries and revalidate both DB snapshots.
use crate::{
    companion_profile::{CompanionPolicy, ExpectedNetwork},
    discovery::{ManagedRole, UnverifiedInventory},
    fleet_profile::{verify_fleet, FleetError, TrustedCompanion, TrustedProject, VerifiedFleet},
    inventory::ResourceCeilings,
    native_audit::{verify_native_snapshot, NativeAuditConfig, NativeAuditError},
    php_audit::{verify_php_snapshot, PhpAuditConfig, PhpAuditError},
    php_profile::{LsmExpectation, PhpPolicy},
};
use bollard::models::ImageInspect;
use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
};
use zawertun_resource_policy::reservations::Kind;
use zawertun_runtime_store::{php::PhpRecord, sftp::NativeSftpRecord, Desired};

#[derive(Debug, PartialEq, Eq)]
pub enum TrustedFleetError {
    Policy,
    Php(PhpAuditError),
    Native(NativeAuditError),
    Fleet(FleetError),
}
struct ImageDefaults<'a> {
    entrypoint: Vec<&'a str>,
    command: Vec<&'a str>,
    environment: BTreeMap<String, String>,
}
fn defaults(image: &ImageInspect) -> Result<ImageDefaults<'_>, TrustedFleetError> {
    let config = image.config.as_ref().ok_or(TrustedFleetError::Policy)?;
    let mut environment = BTreeMap::new();
    for item in config.env.as_ref().into_iter().flatten() {
        let (key, value) = item.split_once('=').ok_or(TrustedFleetError::Policy)?;
        if environment
            .insert(key.to_owned(), value.to_owned())
            .is_some()
        {
            return Err(TrustedFleetError::Policy);
        }
    }
    Ok(ImageDefaults {
        entrypoint: config
            .entrypoint
            .as_ref()
            .into_iter()
            .flatten()
            .map(String::as_str)
            .collect(),
        command: config
            .cmd
            .as_ref()
            .into_iter()
            .flatten()
            .map(String::as_str)
            .collect(),
        environment,
    })
}
fn environment(values: BTreeMap<String, String>) -> Vec<String> {
    values
        .into_iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect()
}
/// Native SFTP must belong to an authoritative PHP project with exactly the
/// same owner/account/desired state. Legacy static and experimental net2ftp
/// containers are rejected, never silently excluded from resource accounting.
/// An empty native snapshot needs no approved SFTP image/configuration.
pub fn collect_trusted_fleet(
    inventory: &UnverifiedInventory,
    php_records: &[PhpRecord],
    php_image: &ImageInspect,
    php_config: &PhpAuditConfig<'_>,
    native_records: &[NativeSftpRecord],
    native: Option<(&ImageInspect, &NativeAuditConfig<'_>)>,
) -> Result<VerifiedFleet, TrustedFleetError> {
    if inventory
        .containers()
        .values()
        .any(|raw| !matches!(raw.role, ManagedRole::Project | ManagedRole::Sftp))
    {
        return Err(TrustedFleetError::Policy);
    }
    verify_php_snapshot(inventory, php_records, php_image, php_config)
        .map_err(TrustedFleetError::Php)?;
    if native_records.is_empty()
        && inventory
            .containers()
            .values()
            .any(|raw| raw.role == ManagedRole::Sftp)
    {
        return Err(TrustedFleetError::Policy);
    }
    // SQLx and deployment policy rows can arrive in different orders.
    // Index by project once, rejecting duplicate bindings before assembly.
    let mut bindings = HashMap::with_capacity(php_records.len());
    for project in php_records {
        if bindings
            .insert(project.intent.project, (project, None, None))
            .is_some()
        {
            return Err(TrustedFleetError::Policy);
        }
    }
    for (index, pin) in php_config.networks.iter().enumerate() {
        let (_, network, _) = bindings
            .get_mut(&pin.project)
            .ok_or(TrustedFleetError::Policy)?;
        if network.replace(index).is_some() {
            return Err(TrustedFleetError::Policy);
        }
    }
    for (index, record) in native_records.iter().enumerate() {
        let (project, _, companion) = bindings
            .get_mut(&record.project)
            .ok_or(TrustedFleetError::Policy)?;
        if companion.replace(index).is_some() {
            return Err(TrustedFleetError::Policy);
        }
        let status = match project.intent.desired {
            Desired::Enabled => "running",
            Desired::ManualStopped => "stopped",
        };
        if record.runtime != "php"
            || record.owner != project.intent.owner
            || record.status != status
            || record.eligible != project.intent.eligible
        {
            return Err(TrustedFleetError::Policy);
        }
    }
    match native {
        Some((image, config)) => {
            if config.projects_root != php_config.projects_root {
                return Err(TrustedFleetError::Policy);
            }
            verify_native_snapshot(inventory, native_records, image, config)
                .map_err(TrustedFleetError::Native)?;
        }
        None if !native_records.is_empty() => return Err(TrustedFleetError::Policy),
        None => (),
    }
    let php_defaults = defaults(php_image)?;
    let native_defaults = native.map(|(image, _)| defaults(image)).transpose()?;
    let php_environments: Vec<_> = php_records
        .iter()
        .map(|record| {
            let mut env = php_defaults.environment.clone();
            env.insert("HOME".to_owned(), "/var/www/html".to_owned());
            env.insert(
                "PS1".to_owned(),
                format!("project@{}:/var/www/html$ ", record.slug),
            );
            environment(env)
        })
        .collect();
    let php_environment_refs: Vec<Vec<_>> = php_environments
        .iter()
        .map(|env| env.iter().map(String::as_str).collect())
        .collect();
    let peers: Vec<Vec<_>> = php_config
        .networks
        .iter()
        .map(|pin| {
            pin.caddy_id
                .iter()
                .chain(pin.mariadb_id.iter())
                .map(String::as_str)
                .collect()
        })
        .collect();
    let mut native_environments = Vec::new();
    let mut native_networks = Vec::new();
    for record in native_records {
        let mut env = native_defaults
            .as_ref()
            .ok_or(TrustedFleetError::Policy)?
            .environment
            .clone();
        env.insert("PUBLIC_KEY".to_owned(), record.public_key.clone());
        native_environments.push(environment(env));
        native_networks.push([ExpectedNetwork {
            name: "zawertun-sftp",
            id: &record.network_id,
        }]);
    }
    let native_environment_refs: Vec<Vec<_>> = native_environments
        .iter()
        .map(|env| env.iter().map(String::as_str).collect())
        .collect();
    let mut policies = Vec::with_capacity(php_records.len());
    for (index, record) in php_records.iter().enumerate() {
        let (_, network, companion) = bindings
            .remove(&record.intent.project)
            .ok_or(TrustedFleetError::Policy)?;
        let pin_index = network.ok_or(TrustedFleetError::Policy)?;
        let pin = &php_config.networks[pin_index];
        let mut companions = Vec::new();
        if let Some(native_index) = companion {
            let record = &native_records[native_index];
            let (_, config) = native.ok_or(TrustedFleetError::Policy)?;
            let defaults = native_defaults.as_ref().ok_or(TrustedFleetError::Policy)?;
            let volume = inventory
                .volumes()
                .get(&format!("zh-sshkeys-{}", record.project))
                .ok_or(TrustedFleetError::Policy)?;
            companions.push(TrustedCompanion {
                id: &record.container_id,
                kind: Kind::Sftp,
                policy: CompanionPolicy {
                    projects_root: config.projects_root,
                    secrets_root: config.secrets_root,
                    image_id: config.image_id,
                    lsm: LsmExpectation::AppArmor(config.apparmor_profile),
                    networks: &native_networks[native_index],
                    key_volume_mountpoint: Some(Path::new(&volume.mountpoint)),
                    native_sftp_port: Some(record.port),
                    expected_image_entrypoint: &defaults.entrypoint,
                    expected_image_command: &defaults.command,
                    expected_environment: &native_environment_refs[native_index],
                },
            });
        }
        policies.push(TrustedProject {
            project: record.intent.project,
            owner: record.intent.owner,
            container_id: &record.container_id,
            php: PhpPolicy {
                resources: ResourceCeilings {
                    memory_bytes: 128 * 1024 * 1024,
                    nano_cpus: 250_000_000,
                    pids: 64,
                },
                projects_root: php_config.projects_root,
                image_id: php_config.image_id,
                network_id: &pin.network_id,
                lsm: LsmExpectation::AppArmor(php_config.apparmor_profile),
                expected_image_entrypoint: &php_defaults.entrypoint,
                expected_image_command: &php_defaults.command,
                expected_environment: &php_environment_refs[index],
            },
            php_infrastructure_ids: &peers[pin_index],
            net2ftp_ingress_ids: &[],
            companions,
        });
    }
    verify_fleet(inventory, policies).map_err(TrustedFleetError::Fleet)
}
