#![recursion_limit = "512"]
#[path = "common/php_fixture.rs"]
mod php;
#[path = "common/companion_fixture.rs"]
mod sftp;
use serde_json::json;
use std::path::Path;
use zawertun_resource_policy::reservations::Kind;
use zawertun_runtime_inspector::{
    discovery::{discover, DiscoveryConfig},
    fleet_profile::{verify_fleet, FleetError},
};
#[path = "common/fleet_fixture.rs"]
mod fixture;
use fixture::{policies, Source, NATIVE_ID};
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
