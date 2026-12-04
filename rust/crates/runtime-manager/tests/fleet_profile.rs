#![recursion_limit = "512"]
#[path = "common/php_fixture.rs"]
mod php;
#[path = "common/companion_fixture.rs"]
mod sftp;
use bollard::models::{ContainerInspectResponse, ContainerSummary, NetworkInspect, Volume};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path};
use zawertun_resource_policy::reservations::Kind;
use zawertun_runtime_inspector::{
    companion_profile::ExpectedNetwork,
    discovery::{discover, DiscoveryConfig, DiscoveryError, InventoryReader},
    fleet_profile::{verify_fleet, FleetError, TrustedCompanion, TrustedProject},
};
const NATIVE_ID: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const NATIVE: &[ExpectedNetwork<'static>] = &[ExpectedNetwork {
    name: "zawertun-sftp",
    id: NATIVE_ID,
}];
struct Source {
    containers: BTreeMap<String, Value>,
    networks: BTreeMap<String, Value>,
    volumes: BTreeMap<String, Value>,
}
impl Source {
    fn new(native: bool) -> Self {
        let value = php::fixture();
        let key = value["Id"].as_str().unwrap().to_string();
        let short = php::project().simple().to_string()[..10].to_string();
        let network = json!({"Id":php::NETWORK,"Name":format!("zh-net-{}",php::project()),"Driver":"bridge","Scope":"local","Internal":true,"Ingress":false,"ConfigOnly":false,"Attachable":false,"Labels":{"zawertun.project":php::project().to_string()},"Options":{"com.docker.network.bridge.name":format!("zh{short}")},"Containers":{key.clone():{"Name":format!("zh-p-{}",php::project())}}});
        let mut result = Self {
            containers: [(key, value)].into(),
            networks: [(php::NETWORK.into(), network)].into(),
            volumes: BTreeMap::new(),
        };
        if native {
            let mut value = sftp::fixture(Kind::Sftp);
            value["NetworkSettings"]["Networks"] = json!({"zawertun-sftp":{"NetworkID":NATIVE_ID}});
            let key = value["Id"].as_str().unwrap().to_string();
            result.containers.insert(key.clone(), value);
            result.networks.insert(NATIVE_ID.into(),json!({"Id":NATIVE_ID,"Name":"zawertun-sftp","Driver":"bridge","Scope":"local","Internal":false,"Ingress":false,"ConfigOnly":false,"Attachable":false,"Labels":{},"Options":{"com.docker.network.bridge.name":"zh-sftp","com.docker.network.bridge.enable_icc":"false"},"Containers":{key:{"Name":format!("zh-sftp-{}",php::project())}}}));
            let name = format!("zh-sshkeys-{}", php::project());
            result.volumes.insert(name.clone(),json!({"Name":name,"Driver":"local","Scope":"local","Labels":{},"Options":{},"Mountpoint":format!("/var/lib/docker/volumes/{name}/_data")}));
        }
        result
    }
}
impl InventoryReader for Source {
    async fn containers(&self) -> Result<Vec<ContainerSummary>, DiscoveryError> {
        Ok(self.containers.iter().map(|(key,value)|serde_json::from_value(json!({"Id":key,"Names":[value["Name"]],"ImageID":value["Image"],"Labels":value["Config"]["Labels"],"State":value["State"]["Status"]})).unwrap()).collect())
    }
    async fn container(&self, key: &str) -> Result<ContainerInspectResponse, DiscoveryError> {
        Ok(serde_json::from_value(self.containers[key].clone()).unwrap())
    }
    async fn network(&self, key: &str) -> Result<NetworkInspect, DiscoveryError> {
        Ok(serde_json::from_value(self.networks[key].clone()).unwrap())
    }
    async fn volume(&self, key: &str) -> Result<Volume, DiscoveryError> {
        Ok(serde_json::from_value(self.volumes[key].clone()).unwrap())
    }
}
fn policies(native: bool) -> Vec<TrustedProject<'static>> {
    let companions = if native {
        let mut policy = sftp::policy(Kind::Sftp);
        policy.networks = NATIVE;
        vec![TrustedCompanion {
            id: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
            kind: Kind::Sftp,
            policy,
        }]
    } else {
        vec![]
    };
    vec![TrustedProject {
        project: php::project(),
        owner: php::owner(),
        container_id: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        php: php::policy(),
        php_infrastructure_ids: &[],
        net2ftp_ingress_ids: &[],
        companions,
    }]
}
#[tokio::test]
async fn verifies_php_and_ownerless_native_sftp_from_independent_policy_and_volume_graph() {
    let source = Source::new(true);
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let fleet = verify_fleet(&raw, policies(true)).unwrap();
    assert_eq!(fleet.projects().len(), 1);
    assert_eq!(fleet.companions().len(), 1);
    assert_eq!(fleet.companions()[0].request.memory_bytes, 32 * 1024 * 1024);
    assert_eq!(fleet.companions()[0].owner, php::owner());
    let (projects, companions) = fleet.into_parts();
    assert_eq!(projects[0].project.owner, companions[0].owner);
}
#[tokio::test]
async fn rejects_extra_missing_duplicate_and_forged_infrastructure_inventory() {
    let source = Source::new(true);
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert!(matches!(
        verify_fleet(&raw, policies(false)),
        Err(FleetError::Inventory)
    ));
    assert!(matches!(
        verify_fleet(&raw, vec![]),
        Err(FleetError::Inventory)
    ));
    let mut policy = policies(true);
    policy.push(policies(false).remove(0));
    assert!(matches!(
        verify_fleet(&raw, policy),
        Err(FleetError::Policy)
    ));
    let mut policy = policies(true);
    policy[0].php_infrastructure_ids =
        &["dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"];
    assert!(matches!(
        verify_fleet(&raw, policy),
        Err(FleetError::Inventory)
    ));
}
#[tokio::test]
async fn rejects_foreign_peer_wrong_owner_and_disallowed_sftp_bridge() {
    let mut source = Source::new(true);
    source.networks.get_mut(NATIVE_ID).unwrap()["Containers"]
        ["ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"] =
        json!({"Name":"foreign"});
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert!(matches!(
        verify_fleet(&raw, policies(true)),
        Err(FleetError::Network)
    ));
    let mut source = Source::new(true);
    source.networks.get_mut(NATIVE_ID).unwrap()["Options"]
        ["com.docker.network.bridge.enable_icc"] = json!("true");
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert!(matches!(
        verify_fleet(&raw, policies(true)),
        Err(FleetError::Network)
    ));
    let source = Source::new(false);
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let mut policy = policies(false);
    policy[0].owner = sftp::project();
    assert!(verify_fleet(&raw, policy).is_err());
}
#[tokio::test]
async fn independently_inspected_key_volume_cannot_be_replaced_with_container_mount_claim() {
    let mut source = Source::new(true);
    let key = "d".repeat(64);
    let path = "/other/volumes/zh-sshkeys-00000000-0000-0000-0000-000000000001/_data";
    let mounts = source.containers.get_mut(&key).unwrap()["Mounts"]
        .as_array_mut()
        .unwrap();
    for mount in mounts.iter_mut() {
        if mount["Type"] == "volume" {
            mount["Source"] = json!(path);
        }
    }
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let mut policy = policies(true);
    policy[0].companions[0].policy.key_volume_mountpoint = Some(Path::new(path));
    assert!(matches!(
        verify_fleet(&raw, policy),
        Err(FleetError::Volume)
    ));
    let mut source = Source::new(true);
    source.volumes.values_mut().next().unwrap()["Options"] =
        json!({"device":"/etc","type":"none","o":"bind"});
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert!(matches!(
        verify_fleet(&raw, policies(true)),
        Err(FleetError::Volume)
    ));
}
#[tokio::test]
async fn rejects_partial_net2ftp_and_preserves_no_companion_php_only_case() {
    let source = Source::new(false);
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert_eq!(
        verify_fleet(&raw, policies(false))
            .unwrap()
            .projects()
            .len(),
        1
    );
    let source = Source::new(true);
    let raw = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let mut policy = policies(true);
    policy[0].companions[0].kind = Kind::Net2FtpApp;
    assert!(matches!(
        verify_fleet(&raw, policy),
        Err(FleetError::Policy)
    ));
}
