#![allow(dead_code)]
use super::{php, sftp};
use bollard::models::{ContainerInspectResponse, ContainerSummary, NetworkInspect, Volume};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use zawertun_resource_policy::reservations::Kind;
use zawertun_runtime_inspector::{
    companion_profile::ExpectedNetwork,
    discovery::{DiscoveryError, InventoryReader},
    fleet_profile::{TrustedCompanion, TrustedProject},
};
pub const NATIVE_ID: &str = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const NATIVE: &[ExpectedNetwork<'static>] = &[ExpectedNetwork {
    name: "zawertun-sftp",
    id: NATIVE_ID,
}];
pub struct Source {
    pub containers: BTreeMap<String, Value>,
    pub networks: BTreeMap<String, Value>,
    pub volumes: BTreeMap<String, Value>,
}
impl Source {
    pub fn new(native: bool) -> Self {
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
pub fn policies(native: bool) -> Vec<TrustedProject<'static>> {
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
