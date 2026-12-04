//! Bounded read-only discovery, NOT an adoption/security attestation.
//!
//! Capture all managed roles, including stopped and label-damaged resources.
//! Every result must still be checked against trusted PostgreSQL identities,
//! pinned images, role/security/network/volume policies and effective host
//! isolation. Stable repeated metadata does not replace exclusive writer handoff.
use bollard::{
    models::{ContainerInspectResponse, ContainerSummary, NetworkInspect, Volume},
    query_parameters::ListContainersOptionsBuilder,
    Docker,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    future::Future,
    time::Duration,
};
use tokio::time::timeout;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum ManagedRole {
    Project,
    Sftp,
    Net2FtpApp,
    Net2FtpSftp,
    Net2FtpGateway,
}

#[derive(Clone, Copy)]
pub struct DiscoveryConfig {
    pub max_host_containers: usize,
    pub max_managed_containers: usize,
    pub max_networks: usize,
    pub max_volumes: usize,
    pub request_timeout: Duration,
    pub overall_timeout: Duration,
}
impl Default for DiscoveryConfig {
    fn default() -> Self {
        Self {
            max_host_containers: 10000,
            max_managed_containers: 1500,
            max_networks: 1000,
            max_volumes: 1000,
            request_timeout: Duration::from_secs(5),
            overall_timeout: Duration::from_secs(120),
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiscoveryError {
    InvalidConfig,
    Unavailable,
    Timeout,
    OverallTimeout,
    Limit,
    Identity,
    Unsupported,
    Unstable,
    Reference,
}

pub trait InventoryReader: Send + Sync {
    fn containers(
        &self,
    ) -> impl Future<Output = Result<Vec<ContainerSummary>, DiscoveryError>> + Send;
    fn container(
        &self,
        id: &str,
    ) -> impl Future<Output = Result<ContainerInspectResponse, DiscoveryError>> + Send;
    fn network(
        &self,
        id: &str,
    ) -> impl Future<Output = Result<NetworkInspect, DiscoveryError>> + Send;
    fn volume(&self, name: &str) -> impl Future<Output = Result<Volume, DiscoveryError>> + Send;
}
#[derive(Clone)]
pub struct DockerInventoryReader(pub Docker);
impl InventoryReader for DockerInventoryReader {
    async fn containers(&self) -> Result<Vec<ContainerSummary>, DiscoveryError> {
        self.0
            .list_containers(Some(
                ListContainersOptionsBuilder::default().all(true).build(),
            ))
            .await
            .map_err(|_| DiscoveryError::Unavailable)
    }
    async fn container(&self, id: &str) -> Result<ContainerInspectResponse, DiscoveryError> {
        self.0
            .inspect_container(id, None)
            .await
            .map_err(|_| DiscoveryError::Unavailable)
    }
    async fn network(&self, id: &str) -> Result<NetworkInspect, DiscoveryError> {
        self.0
            .inspect_network(id, None)
            .await
            .map_err(|_| DiscoveryError::Unavailable)
    }
    async fn volume(&self, name: &str) -> Result<Volume, DiscoveryError> {
        self.0
            .inspect_volume(name)
            .await
            .map_err(|_| DiscoveryError::Unavailable)
    }
}

pub struct DiscoveredContainer {
    pub project: Uuid,
    pub role: ManagedRole,
    pub inspect: ContainerInspectResponse,
}
/// Private collections prevent treating partial discovery as a completed result.
/// Accessors expose raw Docker metadata only to trusted internal coordinators;
/// never serialize this object onto a tenant-facing or unauthenticated API.
pub struct UnverifiedInventory {
    containers: BTreeMap<String, DiscoveredContainer>,
    networks: BTreeMap<String, NetworkInspect>,
    volumes: BTreeMap<String, Volume>,
}
impl UnverifiedInventory {
    pub fn containers(&self) -> &BTreeMap<String, DiscoveredContainer> {
        &self.containers
    }
    pub fn networks(&self) -> &BTreeMap<String, NetworkInspect> {
        &self.networks
    }
    pub fn volumes(&self) -> &BTreeMap<String, Volume> {
        &self.volumes
    }
}
#[derive(PartialEq, Eq)]
struct Fingerprint {
    name: String,
    labels: BTreeMap<String, String>,
    image: String,
    state: String,
    project: Uuid,
    role: ManagedRole,
}
fn id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn identity(name: &str) -> Result<(Uuid, ManagedRole), DiscoveryError> {
    for (prefix, role) in [
        ("/zh-n2f-gateway-", ManagedRole::Net2FtpGateway),
        ("/zh-n2f-sftp-", ManagedRole::Net2FtpSftp),
        ("/zh-n2f-", ManagedRole::Net2FtpApp),
        ("/zh-sftp-", ManagedRole::Sftp),
        ("/zh-p-", ManagedRole::Project),
    ] {
        if let Some(value) = name.strip_prefix(prefix) {
            let uuid = Uuid::parse_str(value).map_err(|_| DiscoveryError::Identity)?;
            if uuid.is_nil() || uuid.to_string() != value {
                return Err(DiscoveryError::Identity);
            }
            return Ok((uuid, role));
        }
    }
    Err(DiscoveryError::Unsupported)
}
fn managed_name(name: &str) -> bool {
    ["/zh-p-", "/zh-sftp-", "/zh-n2f-"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
}
fn summaries(
    rows: Vec<ContainerSummary>,
    config: DiscoveryConfig,
) -> Result<BTreeMap<String, Fingerprint>, DiscoveryError> {
    if rows.len() > config.max_host_containers {
        return Err(DiscoveryError::Limit);
    }
    let mut result = BTreeMap::new();
    let mut seen = BTreeSet::new();
    let mut roles = BTreeSet::new();
    for row in rows {
        let key = row.id.ok_or(DiscoveryError::Identity)?;
        if !id(&key) || !seen.insert(key.clone()) {
            return Err(DiscoveryError::Identity);
        }
        let names = row.names.ok_or(DiscoveryError::Identity)?;
        if names.is_empty() || names.len() > 16 || names.iter().any(|name| name.len() > 256) {
            return Err(DiscoveryError::Identity);
        }
        let labels = row.labels.unwrap_or_default();
        if !labels.contains_key("zawertun.project") && !names.iter().any(|name| managed_name(name))
        {
            continue;
        }
        if names.len() != 1 {
            return Err(DiscoveryError::Identity);
        }
        if result.len() >= config.max_managed_containers {
            return Err(DiscoveryError::Limit);
        }
        let name = names.into_iter().next().expect("one name");
        let (project, role) = identity(&name)?;
        if labels.get("zawertun.project").map(String::as_str) != Some(project.to_string().as_str())
            || !roles.insert((project, role))
        {
            return Err(DiscoveryError::Identity);
        }
        let image = row
            .image_id
            .filter(|v| v.strip_prefix("sha256:").is_some_and(id))
            .ok_or(DiscoveryError::Identity)?;
        let state = row.state.ok_or(DiscoveryError::Identity)?.to_string();
        if !matches!(state.as_str(), "created" | "running" | "exited") {
            return Err(DiscoveryError::Unstable);
        }
        result.insert(
            key,
            Fingerprint {
                name,
                labels: labels.into_iter().collect(),
                image,
                state,
                project,
                role,
            },
        );
    }
    Ok(result)
}
async fn bounded<T>(
    duration: Duration,
    future: impl Future<Output = Result<T, DiscoveryError>>,
) -> Result<T, DiscoveryError> {
    timeout(duration, future)
        .await
        .map_err(|_| DiscoveryError::Timeout)?
}

pub async fn discover(
    source: &impl InventoryReader,
    config: DiscoveryConfig,
) -> Result<UnverifiedInventory, DiscoveryError> {
    if !(1..=10000).contains(&config.max_host_containers)
        || !(1..=10000).contains(&config.max_managed_containers)
        || config.max_managed_containers > config.max_host_containers
        || !(1..=10000).contains(&config.max_networks)
        || !(1..=10000).contains(&config.max_volumes)
        || config.request_timeout.is_zero()
        || config.request_timeout > Duration::from_secs(30)
        || config.overall_timeout.is_zero()
        || config.overall_timeout > Duration::from_secs(300)
    {
        return Err(DiscoveryError::InvalidConfig);
    }
    timeout(config.overall_timeout, async {
        let before = summaries(
            bounded(config.request_timeout, source.containers()).await?,
            config,
        )?;
        let mut containers = BTreeMap::new();
        let mut network_refs = BTreeMap::new();
        let mut network_names = BTreeMap::new();
        let mut volume_refs = BTreeSet::new();
        for (key, fingerprint) in &before {
            let value = bounded(config.request_timeout, source.container(key)).await?;
            if value.id.as_deref() != Some(key.as_str())
                || value.name.as_deref() != Some(fingerprint.name.as_str())
                || value.image.as_deref() != Some(fingerprint.image.as_str())
                || value
                    .config
                    .as_ref()
                    .and_then(|c| c.labels.as_ref())
                    .map(|l| {
                        l.iter()
                            .map(|(k, v)| (k.clone(), v.clone()))
                            .collect::<BTreeMap<_, _>>()
                    })
                    != Some(fingerprint.labels.clone())
                || value
                    .state
                    .as_ref()
                    .and_then(|s| s.status)
                    .map(|s| s.to_string())
                    .as_deref()
                    != Some(fingerprint.state.as_str())
            {
                return Err(DiscoveryError::Unstable);
            }
            let networks = value
                .network_settings
                .as_ref()
                .and_then(|n| n.networks.as_ref())
                .ok_or(DiscoveryError::Reference)?;
            for (name, network) in networks {
                let network_id = network
                    .network_id
                    .as_deref()
                    .filter(|v| id(v))
                    .ok_or(DiscoveryError::Reference)?;
                if name.is_empty()
                    || name.len() > 255
                    || name.chars().any(|c| c.is_control() || c == '/')
                {
                    return Err(DiscoveryError::Reference);
                }
                if let Some(previous) = network_names.insert(name.clone(), network_id.to_owned()) {
                    if previous != network_id {
                        return Err(DiscoveryError::Reference);
                    }
                }
                if let Some(previous) = network_refs.insert(network_id.to_owned(), name.clone()) {
                    if previous != *name {
                        return Err(DiscoveryError::Reference);
                    }
                }
                if network_refs.len() > config.max_networks {
                    return Err(DiscoveryError::Limit);
                }
            }
            for mount in value.mounts.as_deref().unwrap_or_default() {
                if mount.typ.as_deref() != Some("volume") {
                    continue;
                }
                let name = mount.name.as_deref().ok_or(DiscoveryError::Reference)?;
                let expected = match fingerprint.role {
                    ManagedRole::Sftp => format!("zh-sshkeys-{}", fingerprint.project),
                    ManagedRole::Net2FtpSftp => format!("zh-n2f-keys-{}", fingerprint.project),
                    _ => return Err(DiscoveryError::Reference),
                };
                if name != expected {
                    return Err(DiscoveryError::Reference);
                }
                volume_refs.insert(name.to_owned());
                if volume_refs.len() > config.max_volumes {
                    return Err(DiscoveryError::Limit);
                }
            }
            containers.insert(
                key.clone(),
                DiscoveredContainer {
                    project: fingerprint.project,
                    role: fingerprint.role,
                    inspect: value,
                },
            );
        }
        let mut networks = BTreeMap::new();
        let mut volumes = BTreeMap::new();
        for (key, name) in network_refs {
            let network = bounded(config.request_timeout, source.network(&key)).await?;
            if network.id.as_deref() != Some(key.as_str())
                || network.name.as_deref() != Some(name.as_str())
            {
                return Err(DiscoveryError::Reference);
            }
            networks.insert(key, network);
        }
        for name in volume_refs {
            let volume = bounded(config.request_timeout, source.volume(&name)).await?;
            if volume.name != name {
                return Err(DiscoveryError::Reference);
            }
            volumes.insert(name, volume);
        }
        // Network membership and volume options can change without a new
        // container ID. Recheck those references as well as managed membership.
        for (key, network) in &networks {
            if bounded(config.request_timeout, source.network(key)).await? != *network {
                return Err(DiscoveryError::Unstable);
            }
        }
        for (name, volume) in &volumes {
            if bounded(config.request_timeout, source.volume(name)).await? != *volume {
                return Err(DiscoveryError::Unstable);
            }
        }
        if summaries(
            bounded(config.request_timeout, source.containers()).await?,
            config,
        )? != before
        {
            return Err(DiscoveryError::Unstable);
        }
        Ok(UnverifiedInventory {
            containers,
            networks,
            volumes,
        })
    })
    .await
    .map_err(|_| DiscoveryError::OverallTimeout)?
}
