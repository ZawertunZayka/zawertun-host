//! Opt-in real Docker test. Ordinary workspace tests explicitly ignore it.
//! Run only through scripts/test-runtime-docker.sh on a disposable CI runner.
use bollard::{Docker, API_DEFAULT_VERSION};
use std::{env, path::PathBuf};
use uuid::Uuid;
use zawertun_runtime_inspector::{
    control::{BollardOperations, ContainerOperations},
    discovery::{discover, DiscoveryConfig, DockerInventoryReader},
    fleet_profile::{verify_fleet, TrustedProject},
    inventory::ResourceCeilings,
    network_profile::verify_network_profile,
    php_profile::{verify_php_configuration, LsmExpectation, PhpPolicy},
};

fn required(name: &str) -> String {
    env::var(name).unwrap_or_else(|_| panic!("disposable Docker lab requires {name}"))
}

#[tokio::test]
#[ignore = "requires explicit disposable Docker lab runner, never production"]
async fn real_php_configuration_network_and_pinned_stop_start() {
    assert_eq!(required("GITHUB_ACTIONS"), "true");
    assert_eq!(required("CI"), "true");
    assert_eq!(required("RUNNER_ENVIRONMENT"), "github-hosted");
    assert_eq!(required("ZAWERTUN_DISPOSABLE_DOCKER_TESTS"), "1");
    let project = Uuid::parse_str(&required("ZAWERTUN_TEST_PROJECT")).unwrap();
    let owner = Uuid::parse_str(&required("ZAWERTUN_TEST_OWNER")).unwrap();
    let container_id = required("ZAWERTUN_TEST_CONTAINER_ID");
    let network_id = required("ZAWERTUN_TEST_NETWORK_ID");
    let image_id = required("ZAWERTUN_TEST_IMAGE_ID");
    let root = PathBuf::from(required("ZAWERTUN_TEST_PROJECTS_ROOT"));
    assert!(root.starts_with("/tmp"), "test data must be disposable");
    let docker = Docker::connect_with_unix(
        &required("ZAWERTUN_TEST_DOCKER_SOCKET"),
        15,
        API_DEFAULT_VERSION,
    )
    .unwrap();
    let make_policy = || PhpPolicy {
        resources: ResourceCeilings {
            memory_bytes: 128 * 1024 * 1024,
            nano_cpus: 250_000_000,
            pids: 64,
        },
        projects_root: &root,
        image_id: &image_id,
        network_id: &network_id,
        lsm: LsmExpectation::AppArmor("docker-default"),
    };
    let policy = make_policy();
    let inspected = docker.inspect_container(&container_id, None).await.unwrap();
    assert_eq!(inspected.id.as_deref(), Some(container_id.as_str()));
    assert_eq!(
        inspected
            .config
            .as_ref()
            .and_then(|c| c.labels.as_ref())
            .and_then(|l| l.get("zawertun.disposable-test"))
            .map(String::as_str),
        Some("php-adoption-v1"),
        "refusing mutation of a container outside the disposable lab"
    );
    eprintln!(
        "Docker inspect OomKillDisable={:?}",
        inspected
            .host_config
            .as_ref()
            .and_then(|h| h.oom_kill_disable)
    );
    let profile = verify_php_configuration(&inspected, project, owner, &policy)
        .unwrap_or_else(|error| panic!("real running PHP configuration rejected: {error:?}"));
    assert!(profile.project.running);
    let network = docker.inspect_network(&network_id, None).await.unwrap();
    verify_network_profile(&network, project, &network_id, &container_id, true, &[])
        .unwrap_or_else(|error| panic!("real active network rejected: {error:?}"));
    let reader = DockerInventoryReader(docker.clone());
    let discovered = discover(&reader, DiscoveryConfig::default()).await.unwrap();
    assert_eq!(discovered.containers().len(), 1);
    assert_eq!(discovered.networks().len(), 1);
    assert!(discovered.containers().contains_key(&container_id));
    let fleet = verify_fleet(
        &discovered,
        vec![TrustedProject {
            project,
            owner,
            container_id: &container_id,
            php: make_policy(),
            php_infrastructure_ids: &[],
            net2ftp_ingress_ids: &[],
            companions: vec![],
        }],
    )
    .expect("real Docker inventory must pass complete fleet verification");
    let operations =
        BollardOperations::from_verified_inventory(docker.clone(), fleet.into_parts().0).unwrap();
    assert!(operations.inspect(project, owner).await.unwrap().running);
    operations.stop(project).await.unwrap();
    assert!(!operations.inspect(project, owner).await.unwrap().running);
    let stopped = docker.inspect_container(&container_id, None).await.unwrap();
    let stopped_inventory = discover(&reader, DiscoveryConfig::default()).await.unwrap();
    assert_eq!(
        stopped_inventory.containers().len(),
        1,
        "stopped resources must remain in complete inventory"
    );
    assert_eq!(
        stopped_inventory.containers()[&container_id]
            .inspect
            .state
            .as_ref()
            .unwrap()
            .running,
        Some(false)
    );
    let profile = verify_php_configuration(&stopped, project, owner, &policy)
        .unwrap_or_else(|error| panic!("real stopped PHP configuration rejected: {error:?}"));
    assert!(!profile.project.running);
    let network = docker.inspect_network(&network_id, None).await.unwrap();
    verify_network_profile(&network, project, &network_id, &container_id, false, &[])
        .unwrap_or_else(|error| panic!("real sleeping network rejected: {error:?}"));
    operations.start(project).await.unwrap();
    assert!(operations.inspect(project, owner).await.unwrap().running);
    let restarted = docker.inspect_container(&container_id, None).await.unwrap();
    verify_php_configuration(&restarted, project, owner, &policy)
        .unwrap_or_else(|error| panic!("real restarted PHP configuration rejected: {error:?}"));
    let network = docker.inspect_network(&network_id, None).await.unwrap();
    verify_network_profile(&network, project, &network_id, &container_id, true, &[])
        .unwrap_or_else(|error| panic!("real restarted network rejected: {error:?}"));
}
