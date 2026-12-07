//! Discovery is unverified metadata, not permission to start any container.
use bollard::models::{ContainerInspectResponse, ContainerSummary, NetworkInspect, Volume};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Mutex,
    },
    time::Duration,
};
use uuid::Uuid;
use zawertun_runtime_inspector::discovery::{
    discover, DiscoveryConfig, DiscoveryError, InventoryReader, ManagedRole,
};
fn project() -> Uuid {
    Uuid::from_u128(1)
}
fn cid() -> String {
    "a".repeat(64)
}
fn nid() -> String {
    "c".repeat(64)
}
fn summary(name: &str, key: &str) -> Value {
    json!({"Id":key,"Names":[name],"ImageID":format!("sha256:{}","b".repeat(64)),"Labels":{"zawertun.project":project().to_string()},"State":"running"})
}
struct Fake {
    rows: Vec<ContainerSummary>,
    values: BTreeMap<String, ContainerInspectResponse>,
    networks: BTreeMap<String, NetworkInspect>,
    volumes: BTreeMap<String, Volume>,
    listed: AtomicUsize,
    inspected: AtomicUsize,
    network_reads: AtomicUsize,
    volume_reads: AtomicUsize,
    change_list: bool,
    change_network: bool,
    change_volume: bool,
    block_list: bool,
    calls: Mutex<Vec<String>>,
}
impl Fake {
    fn new() -> Self {
        let name = format!("/zh-p-{}", project());
        let info = json!({"Id":cid(),"Name":name,"Image":format!("sha256:{}","b".repeat(64)),"Config":{"Labels":{"zawertun.project":project().to_string()}},"State":{"Running":true,"Status":"running"},"Mounts":[],"NetworkSettings":{"Networks":{format!("zh-net-{}",project()):{"NetworkID":nid()}}}});
        Self{rows:vec![serde_json::from_value(summary(&name,&cid())).unwrap()],values:[(cid(),serde_json::from_value(info).unwrap())].into(),
            networks:[(nid(),serde_json::from_value(json!({"Id":nid(),"Name":format!("zh-net-{}",project()),"Internal":true,"Containers":{cid():{"Name":name}}})).unwrap())].into(),volumes:BTreeMap::new(),
            listed:AtomicUsize::new(0),inspected:AtomicUsize::new(0),network_reads:AtomicUsize::new(0),volume_reads:AtomicUsize::new(0),change_list:false,change_network:false,change_volume:false,block_list:false,calls:Mutex::new(vec![])}
    }
    fn sftp(&mut self) {
        let key = "d".repeat(64);
        let name = format!("/zh-sftp-{}", project());
        let volume = format!("zh-sshkeys-{}", project());
        self.rows
            .push(serde_json::from_value(summary(&name, &key)).unwrap());
        let info = json!({"Id":key,"Name":name,"Image":format!("sha256:{}","b".repeat(64)),"Config":{"Labels":{"zawertun.project":project().to_string()}},"State":{"Running":true,"Status":"running"},"Mounts":[{"Type":"volume","Name":volume}],"NetworkSettings":{"Networks":{format!("zh-net-{}",project()):{"NetworkID":nid()}}}});
        self.values
            .insert(key, serde_json::from_value(info).unwrap());
        self.volumes.insert(volume.clone(),serde_json::from_value(json!({"Name":volume,"Driver":"local","Labels":{},"Options":{},"Scope":"local","Mountpoint":format!("/var/lib/docker/volumes/{volume}/_data")})).unwrap());
    }
}
impl InventoryReader for Fake {
    async fn containers(&self) -> Result<Vec<ContainerSummary>, DiscoveryError> {
        self.calls.lock().unwrap().push("list".into());
        let count = self.listed.fetch_add(1, Ordering::SeqCst);
        if self.block_list {
            std::future::pending::<()>().await;
        }
        let mut rows = self.rows.clone();
        if self.change_list && count > 0 {
            rows.clear();
        }
        Ok(rows)
    }
    async fn container(&self, key: &str) -> Result<ContainerInspectResponse, DiscoveryError> {
        self.inspected.fetch_add(1, Ordering::SeqCst);
        self.calls.lock().unwrap().push(format!("container:{key}"));
        self.values
            .get(key)
            .cloned()
            .ok_or(DiscoveryError::Unavailable)
    }
    async fn network(&self, key: &str) -> Result<NetworkInspect, DiscoveryError> {
        let count = self.network_reads.fetch_add(1, Ordering::SeqCst);
        let mut value = self
            .networks
            .get(key)
            .cloned()
            .ok_or(DiscoveryError::Unavailable)?;
        if self.change_network && count > 0 {
            value.internal = Some(false);
        }
        Ok(value)
    }
    async fn volume(&self, name: &str) -> Result<Volume, DiscoveryError> {
        let count = self.volume_reads.fetch_add(1, Ordering::SeqCst);
        let mut value = self
            .volumes
            .get(name)
            .cloned()
            .ok_or(DiscoveryError::Unavailable)?;
        if self.change_volume && count > 0 {
            value.driver = "nfs".into();
        }
        Ok(value)
    }
}
#[tokio::test]
async fn discovers_managed_projects_companions_stopped_containers_and_shared_references() {
    let mut source = Fake::new();
    source.sftp();
    let key = cid();
    source.rows[0].state = Some(serde_json::from_value(json!("exited")).unwrap());
    let state = source.values.get_mut(&key).unwrap().state.as_mut().unwrap();
    state.running = Some(false);
    state.status = Some(serde_json::from_value(json!("exited")).unwrap());
    source.rows.push(
        serde_json::from_value(json!({"Id":"f".repeat(64),"Names":["/infrastructure"]})).unwrap(),
    );
    let result = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert_eq!(result.containers().len(), 2);
    assert_eq!(result.networks().len(), 1);
    assert_eq!(result.volumes().len(), 1);
    assert_eq!(result.containers()[&key].role, ManagedRole::Project);
    assert_eq!(
        result.containers()[&key]
            .inspect
            .state
            .as_ref()
            .unwrap()
            .running,
        Some(false)
    );
    assert_eq!(result.containers()[&"d".repeat(64)].role, ManagedRole::Sftp);
    assert_eq!(source.listed.load(Ordering::SeqCst), 2);
    assert_eq!(source.network_reads.load(Ordering::SeqCst), 2);
    assert_eq!(source.volume_reads.load(Ordering::SeqCst), 2);
}
#[tokio::test]
async fn never_hides_named_resources_with_damaged_labels_or_unknown_managed_roles() {
    let mut source = Fake::new();
    source.rows[0].labels = None;
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Identity)
    ));
    assert_eq!(source.inspected.load(Ordering::SeqCst), 0);
    let mut source = Fake::new();
    source.rows[0].names = Some(vec!["/unexpected-role".into()]);
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Unsupported)
    ));
}
#[tokio::test]
async fn rejects_duplicate_ids_aliases_and_uncertain_states_before_inspection() {
    let mut duplicate = Fake::new();
    duplicate.rows.push(duplicate.rows[0].clone());
    assert!(matches!(
        discover(&duplicate, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Identity)
    ));
    let mut alias = Fake::new();
    alias.rows[0].names.as_mut().unwrap().push("/alias".into());
    assert!(discover(&alias, DiscoveryConfig::default()).await.is_err());
    let mut restarting = Fake::new();
    restarting.rows[0].state = Some(serde_json::from_value(json!("restarting")).unwrap());
    assert!(matches!(
        discover(&restarting, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Unstable)
    ));
}
#[tokio::test]
async fn rejects_disappearing_containers_and_inspect_identity_image_or_state_drift() {
    for field in ["Id", "Name", "Image", "State", "Labels"] {
        let mut source = Fake::new();
        let mut value = serde_json::to_value(source.values[&cid()].clone()).unwrap();
        match field {
            "Id" => value["Id"] = json!("e".repeat(64)),
            "Name" => value["Name"] = json!("/wrong"),
            "Image" => value["Image"] = json!(format!("sha256:{}", "f".repeat(64))),
            "State" => value["State"]["Status"] = json!("exited"),
            _ => value["Config"]["Labels"] = json!({}),
        };
        source
            .values
            .insert(cid(), serde_json::from_value(value).unwrap());
        assert!(
            matches!(
                discover(&source, DiscoveryConfig::default()).await,
                Err(DiscoveryError::Unstable)
            ),
            "{field}"
        );
    }
    let mut source = Fake::new();
    source.values.clear();
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Unavailable)
    ));
}
#[tokio::test]
async fn detects_membership_network_and_volume_changes_before_returning_any_snapshot() {
    let mut source = Fake::new();
    source.change_list = true;
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Unstable)
    ));
    let mut source = Fake::new();
    source.change_network = true;
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Unstable)
    ));
    let mut source = Fake::new();
    source.sftp();
    source.change_volume = true;
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Unstable)
    ));
}
#[tokio::test]
async fn bounds_container_counts_and_rejects_missing_or_foreign_references() {
    let mut source = Fake::new();
    source.sftp();
    let config = DiscoveryConfig {
        max_managed_containers: 1,
        ..DiscoveryConfig::default()
    };
    assert!(matches!(
        discover(&source, config).await,
        Err(DiscoveryError::Limit)
    ));
    let mut source = Fake::new();
    source.networks.clear();
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Unavailable)
    ));
    let mut source = Fake::new();
    source.networks.get_mut(&nid()).unwrap().name = Some("wrong".into());
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Reference)
    ));
    let mut source = Fake::new();
    source.sftp();
    source.volumes.values_mut().next().unwrap().name = "foreign".into();
    assert!(matches!(
        discover(&source, DiscoveryConfig::default()).await,
        Err(DiscoveryError::Reference)
    ));
}
#[tokio::test(start_paused = true)]
async fn deadlines_and_bad_configuration_fail_without_partial_results() {
    let mut source = Fake::new();
    source.block_list = true;
    assert!(matches!(
        discover(
            &source,
            DiscoveryConfig {
                request_timeout: Duration::from_secs(1),
                ..DiscoveryConfig::default()
            }
        )
        .await,
        Err(DiscoveryError::Timeout)
    ));
    assert!(matches!(
        discover(
            &source,
            DiscoveryConfig {
                overall_timeout: Duration::from_secs(1),
                request_timeout: Duration::from_secs(2),
                ..DiscoveryConfig::default()
            }
        )
        .await,
        Err(DiscoveryError::OverallTimeout)
    ));
    let source = Fake::new();
    assert!(matches!(
        discover(
            &source,
            DiscoveryConfig {
                max_host_containers: 0,
                ..DiscoveryConfig::default()
            }
        )
        .await,
        Err(DiscoveryError::InvalidConfig)
    ));
    assert_eq!(source.listed.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn net2ftp_longest_role_prefixes_are_not_confused_with_the_app_role() {
    let mut source = Fake::new();
    for (index, prefix, role) in [
        (1_u32, "zh-n2f-", ManagedRole::Net2FtpApp),
        (2, "zh-n2f-sftp-", ManagedRole::Net2FtpSftp),
        (3, "zh-n2f-gateway-", ManagedRole::Net2FtpGateway),
    ] {
        let key = index.to_string().repeat(64);
        let name = format!("/{prefix}{}", project());
        source
            .rows
            .push(serde_json::from_value(summary(&name, &key)).unwrap());
        let mut value = serde_json::to_value(source.values[&cid()].clone()).unwrap();
        value["Id"] = json!(key);
        value["Name"] = json!(name);
        source
            .values
            .insert(key.clone(), serde_json::from_value(value).unwrap());
        let snapshot = discover(&source, DiscoveryConfig::default()).await.unwrap();
        assert_eq!(snapshot.containers()[&key].role, role);
    }
}
