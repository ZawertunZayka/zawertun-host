//! Read-only PHP metadata collection. Never a VerifiedFleet, sandbox attestation,
//! writer handoff, or permission to mutate Docker. Deployment pins are operator
//! configuration; they must never be copied from the containers being audited.
use crate::{
    discovery::{ManagedRole, UnverifiedInventory},
    inventory::ResourceCeilings,
    native_audit::same_container_metadata,
    network_profile::verify_network_profile,
    php_profile::{verify_php_configuration, LsmExpectation, PhpPolicy, PhpProfileError},
};
use bollard::models::ImageInspect;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use uuid::Uuid;
use zawertun_runtime_store::{
    php::{ApprovedPhpRecord, PhpRecord},
    Desired,
};

pub struct PhpNetworkPin {
    pub project: Uuid,
    pub network_id: String,
    pub caddy_id: Option<String>,
    pub mariadb_id: Option<String>,
}
pub struct PhpAuditConfig<'a> {
    pub image_id: &'a str,
    pub apparmor_profile: &'a str,
    pub projects_root: &'a Path,
    pub networks: &'a [PhpNetworkPin],
}
#[derive(Debug, Eq, PartialEq)]
pub enum PhpAuditError {
    Policy,
    Identity,
    Image,
    Environment,
    AccountState,
    Profile(PhpProfileError),
    Network,
    Changed,
}
#[derive(Debug, Eq, PartialEq)]
pub struct PhpAuditSummary {
    pub projects: usize,
    pub running: usize,
}
fn id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
/// Private bounded format: UUID=NETWORK_ID,CADDY_ID_OR_-,MARIADB_ID_OR_-;...
/// An empty value is permitted only for an empty authoritative PHP snapshot.
pub fn parse_network_pins(value: &str) -> Result<Vec<PhpNetworkPin>, PhpAuditError> {
    if value.len() > 32768 {
        return Err(PhpAuditError::Policy);
    }
    if value.is_empty() {
        return Ok(Vec::new());
    }
    let mut projects = BTreeSet::new();
    let mut networks = BTreeSet::new();
    let mut result = Vec::new();
    for row in value.split(';') {
        if result.len() >= 100 {
            return Err(PhpAuditError::Policy);
        }
        let (project, pins) = row.split_once('=').ok_or(PhpAuditError::Policy)?;
        let project = Uuid::parse_str(project).map_err(|_| PhpAuditError::Policy)?;
        let pins: Vec<_> = pins.split(',').collect();
        if project.is_nil()
            || !projects.insert(project)
            || pins.len() != 3
            || !id(pins[0])
            || !networks.insert(pins[0])
        {
            return Err(PhpAuditError::Policy);
        }
        let optional = |value: &str| {
            if value == "-" {
                Ok(None)
            } else if id(value) {
                Ok(Some(value.to_owned()))
            } else {
                Err(PhpAuditError::Policy)
            }
        };
        let caddy_id = optional(pins[1])?;
        let mariadb_id = optional(pins[2])?;
        if caddy_id.is_some() && caddy_id == mariadb_id {
            return Err(PhpAuditError::Policy);
        }
        result.push(PhpNetworkPin {
            project,
            network_id: pins[0].to_owned(),
            caddy_id,
            mariadb_id,
        });
    }
    Ok(result)
}
pub fn verify_php_snapshot(
    inventory: &UnverifiedInventory,
    records: &[PhpRecord],
    image: &ImageInspect,
    config: &PhpAuditConfig<'_>,
) -> Result<PhpAuditSummary, PhpAuditError> {
    if records.len() > 100 || records.len() != config.networks.len() {
        return Err(PhpAuditError::Policy);
    }
    if image.id.as_deref() != Some(config.image_id) {
        return Err(PhpAuditError::Image);
    }
    let defaults = image.config.as_ref().ok_or(PhpAuditError::Image)?;
    let entrypoint: Vec<_> = defaults
        .entrypoint
        .as_ref()
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect();
    let command: Vec<_> = defaults
        .cmd
        .as_ref()
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect();
    let mut environment = BTreeMap::new();
    for item in defaults.env.as_ref().into_iter().flatten() {
        let (key, value) = item.split_once('=').ok_or(PhpAuditError::Environment)?;
        if environment
            .insert(key.to_owned(), value.to_owned())
            .is_some()
        {
            return Err(PhpAuditError::Environment);
        }
    }
    let actual: BTreeSet<_> = inventory
        .containers()
        .iter()
        .filter(|(_, c)| c.role == ManagedRole::Project)
        .map(|(id, _)| id.as_str())
        .collect();
    let expected: BTreeSet<_> = records.iter().map(|r| r.container_id.as_str()).collect();
    if expected.len() != records.len() || actual != expected {
        return Err(PhpAuditError::Identity);
    }
    let mut projects = BTreeSet::new();
    let mut networks = BTreeSet::new();
    let mut account_conflict = false;
    let mut running = 0;
    for record in records {
        if !projects.insert(record.intent.project) {
            return Err(PhpAuditError::Identity);
        }
        let pins: Vec<_> = config
            .networks
            .iter()
            .filter(|pin| pin.project == record.intent.project)
            .collect();
        if pins.len() != 1 {
            return Err(PhpAuditError::Policy);
        }
        let pin = pins[0];
        if !id(&pin.network_id) || !networks.insert(&pin.network_id) {
            return Err(PhpAuditError::Policy);
        }
        let container = inventory
            .containers()
            .get(&record.container_id)
            .ok_or(PhpAuditError::Identity)?;
        if container.project != record.intent.project {
            return Err(PhpAuditError::Identity);
        }
        let mut env = environment.clone();
        env.insert("HOME".to_owned(), "/var/www/html".to_owned());
        env.insert(
            "PS1".to_owned(),
            format!("project@{}:/var/www/html$ ", record.slug),
        );
        let env: Vec<_> = env
            .into_iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect();
        let env_refs: Vec<_> = env.iter().map(String::as_str).collect();
        let policy = PhpPolicy {
            resources: ResourceCeilings {
                memory_bytes: 128 * 1024 * 1024,
                nano_cpus: 250_000_000,
                pids: 64,
            },
            projects_root: config.projects_root,
            image_id: config.image_id,
            network_id: &pin.network_id,
            lsm: LsmExpectation::AppArmor(config.apparmor_profile),
            expected_image_entrypoint: &entrypoint,
            expected_image_command: &command,
            expected_environment: &env_refs,
        };
        let verified = verify_php_configuration(
            &container.inspect,
            record.intent.project,
            record.intent.owner,
            &policy,
        )
        .map_err(PhpAuditError::Profile)?;
        if verified.project.request.memory_bytes != u64::from(record.memory_mib) * 1024 * 1024 {
            return Err(PhpAuditError::Policy);
        }
        if verified.project.running
            && (!record.intent.eligible || record.intent.desired == Desired::ManualStopped)
        {
            // Preserve the refusal, but finish checking networks and profiles.
            // A recovery diagnostic must distinguish this from policy drift.
            account_conflict = true;
        }
        running += usize::from(verified.project.running);
        let network = inventory
            .networks()
            .get(&pin.network_id)
            .ok_or(PhpAuditError::Network)?;
        let peers: Vec<_> = pin
            .caddy_id
            .iter()
            .chain(pin.mariadb_id.iter())
            .map(String::as_str)
            .collect();
        verify_network_profile(
            network,
            record.intent.project,
            &pin.network_id,
            &record.container_id,
            verified.project.running,
            &peers,
        )
        .map_err(|_| PhpAuditError::Network)?;
        for (peer, name) in [(&pin.caddy_id, "zh-caddy"), (&pin.mariadb_id, "zh-mariadb")] {
            if let Some(peer) = peer {
                if network
                    .containers
                    .as_ref()
                    .and_then(|c| c.get(peer))
                    .and_then(|c| c.name.as_deref())
                    != Some(name)
                {
                    return Err(PhpAuditError::Network);
                }
            }
        }
    }
    if account_conflict {
        return Err(PhpAuditError::AccountState);
    }
    Ok(PhpAuditSummary {
        projects: records.len(),
        running,
    })
}
/// Read-only verification of separately persisted provisioning approval. This
/// does not grant mutation authority: a future writer must revalidate generation
/// and recipe immediately before mutation under exclusive writer ownership.
/// Deployment image/network pins remain independent; DB cannot widen ceilings.
pub fn verify_approved_php_snapshot(
    inventory: &UnverifiedInventory,
    records: &[ApprovedPhpRecord],
    image: &ImageInspect,
    config: &PhpAuditConfig<'_>,
) -> Result<PhpAuditSummary, PhpAuditError> {
    if records.len() > 100 {
        return Err(PhpAuditError::Policy);
    }
    let legacy: Vec<_> = records.iter().map(|r| r.project.clone()).collect();
    let summary = verify_php_snapshot(inventory, &legacy, image, config);
    if let Err(error) = &summary {
        if *error != PhpAuditError::AccountState {
            return summary;
        }
    }
    for record in records {
        let pins: Vec<_> = config
            .networks
            .iter()
            .filter(|pin| pin.project == record.project.intent.project)
            .collect();
        if record.generation.is_nil()
            || record.image_id != config.image_id
            || pins.len() != 1
            || record.network_id != pins[0].network_id
            || !(50_000_000..=250_000_000).contains(&record.nano_cpus)
            || !(8..=64).contains(&record.pids_limit)
            || (record.restore_mode && record.start_requested)
        {
            return Err(PhpAuditError::Policy);
        }
        let host = inventory
            .containers()
            .get(&record.project.container_id)
            .and_then(|container| container.inspect.host_config.as_ref())
            .ok_or(PhpAuditError::Identity)?;
        if host.nano_cpus != Some(record.nano_cpus as i64)
            || host.pids_limit != Some(i64::from(record.pids_limit))
        {
            return Err(PhpAuditError::Policy);
        }
    }
    summary
}
/// Both snapshots must first pass verification. Metadata stability is only an
/// observation fence: it cannot prove that the legacy writer has stopped.
pub fn unchanged_php_inventory(
    first: &UnverifiedInventory,
    second: &UnverifiedInventory,
    records: &[PhpRecord],
    config: &PhpAuditConfig<'_>,
) -> Result<(), PhpAuditError> {
    for record in records {
        let a = first
            .containers()
            .get(&record.container_id)
            .ok_or(PhpAuditError::Changed)?;
        let b = second
            .containers()
            .get(&record.container_id)
            .ok_or(PhpAuditError::Changed)?;
        if !same_container_metadata(&a.inspect, &b.inspect) {
            return Err(PhpAuditError::Changed);
        }
    }
    for pin in config.networks {
        if first.networks().get(&pin.network_id) != second.networks().get(&pin.network_id) {
            return Err(PhpAuditError::Changed);
        }
    }
    Ok(())
}
