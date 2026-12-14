//! Opt-in real Docker test. Ordinary workspace tests explicitly ignore it.
//! Run only through scripts/test-runtime-docker.sh on a disposable CI runner.
use std::{env, fs::File, path::PathBuf, time::Duration};
use uuid::Uuid;
use zawertun_runtime_inspector::{
    budget::LinuxMetrics,
    control::{BollardOperations, ContainerOperations, ControlError},
    discovery::{discover, DiscoveryConfig, DockerInventoryReader},
    docker_transport::connect_with_pinned_api,
    fleet_profile::{verify_fleet, TrustedProject},
    intent::StartGuard,
    inventory::ResourceCeilings,
    network_profile::verify_network_profile,
    php_profile::{verify_php_configuration, LsmExpectation, PhpPolicy},
    recovery::RecoverySource,
    startup::{PreparedRuntime, StartupConfig},
    writer_lock::WriterLock,
};

use zawertun_resource_policy::{reservations::Ledger, Policy};
use zawertun_runtime_store::{Desired, Error as StoreError, Intent, Version};
use zawertun_scheduler::Scheduler;

// The lab's one trusted identity/intent is a fixture, not a production DB test.
struct LabIdentity {
    project: Uuid,
    owner: Uuid,
}
impl StartGuard for LabIdentity {
    async fn authorize_start(&self, project: Uuid, owner: Uuid) -> Result<(), ControlError> {
        if self.project == project && self.owner == owner {
            Ok(())
        } else {
            Err(ControlError::NotFound)
        }
    }
}
impl RecoverySource for LabIdentity {
    async fn verify(&self, expected: &[Intent]) -> Result<(), StoreError> {
        if self.page(Uuid::nil(), 1).await? != expected {
            return Err(StoreError::StaleVersion);
        }
        Ok(())
    }

    async fn page(&self, after: Uuid, _: i64) -> Result<Vec<Intent>, StoreError> {
        Ok(if after.is_nil() {
            vec![Intent {
                project: self.project,
                owner: self.owner,
                desired: Desired::Enabled,
                eligible: true,
                version: Version {
                    epoch: self.project,
                    revision: 0,
                },
            }]
        } else {
            vec![]
        })
    }
}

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
    assert_eq!(
        required("ZAWERTUN_TEST_DOCKER_SOCKET"),
        "/var/run/docker.sock"
    );
    let docker = connect_with_pinned_api(&required("ZAWERTUN_TEST_DOCKER_SOCKET"), 15)
        .await
        .unwrap();
    let lock_directory = File::open(root.parent().expect("private lab root")).unwrap();
    let writer = WriterLock::acquire(&lock_directory).unwrap();
    // Defaults are obtained from the independently pinned approved image,
    // not from the untrusted container under examination.
    let approved_image = docker.inspect_image(&image_id).await.unwrap();
    assert_eq!(approved_image.id.as_deref(), Some(image_id.as_str()));
    let defaults = approved_image
        .config
        .as_ref()
        .expect("approved image config");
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
    let mut environment = std::collections::BTreeMap::new();
    for value in defaults.env.as_ref().into_iter().flatten() {
        let (key, value) = value
            .split_once('=')
            .expect("valid approved image environment");
        assert!(environment
            .insert(key.to_owned(), value.to_owned())
            .is_none());
    }
    environment.insert("HOME".to_owned(), "/var/www/html".to_owned());
    environment.insert(
        "PS1".to_owned(),
        "project@ci-php-lab:/var/www/html$ ".to_owned(),
    );
    let environment: Vec<_> = environment
        .into_iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect();
    let environment_refs: Vec<_> = environment.iter().map(String::as_str).collect();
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
        expected_image_entrypoint: &entrypoint,
        expected_image_command: &command,
        expected_environment: &environment_refs,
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
    // The shell exits while a detached child remains, outside ExecIDs.
    // The test runner owns this disposable container and all its processes.
    let result = std::process::Command::new("timeout")
        .args([
            "10s",
            "docker",
            "--host",
            "unix:///var/run/docker.sock",
            "exec",
            "--user",
            "1000:1000",
            &container_id,
            "sh",
            "-c",
            "sleep 6 </dev/null >/dev/null 2>&1 &",
        ])
        .status()
        .unwrap();
    assert!(result.success());
    let after_shell = docker.inspect_container(&container_id, None).await.unwrap();
    assert!(after_shell.exec_ids.unwrap_or_default().is_empty());
    let processes = docker
        .top_processes(
            &container_id,
            Some(
                bollard::query_parameters::TopOptionsBuilder::default()
                    .ps_args("-eo pid,ppid,comm")
                    .build(),
            ),
        )
        .await
        .unwrap();
    assert!(processes
        .processes
        .unwrap()
        .iter()
        .any(|row| row.last().is_some_and(|s| s == "sleep")));
    assert_eq!(
        operations.stop(project).await,
        Err(ControlError::ActiveLeases)
    );
    assert!(operations.inspect(project, owner).await.unwrap().running);
    tokio::time::timeout(Duration::from_secs(25), async {
        loop {
            match operations.stop(project).await {
                Err(ControlError::ActiveLeases) => tokio::time::sleep(Duration::from_secs(1)).await,
                result => {
                    result.unwrap();
                    break;
                }
            }
        }
    })
    .await
    .expect("idle PHP did not become stoppable after detached work finished");
    eprintln!("detached_child_veto=true stopped_after_child_exit=true");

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
    // Docker reports running while /bin/sh is still starting PHP-FPM.
    // Wait for the actual two nginx processes and FPM before capturing
    // the next recovery snapshot. The composed stop below must still pass
    // on its first attempt without any retry or override of its guard.
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let top = docker
                .top_processes(
                    &container_id,
                    Some(
                        bollard::query_parameters::TopOptionsBuilder::default()
                            .ps_args("-eo pid,ppid,comm")
                            .build(),
                    ),
                )
                .await
                .unwrap();
            let rows = top.processes.expect("missing Docker process list");
            let count = |name: &str| {
                rows.iter()
                    .filter(|row| row.last().is_some_and(|s| s == name))
                    .count()
            };
            if count("nginx") == 2 && count("php-fpm") == 1 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("restarted nginx and PHP-FPM did not become ready");
    let restarted = docker.inspect_container(&container_id, None).await.unwrap();
    verify_php_configuration(&restarted, project, owner, &policy)
        .unwrap_or_else(|error| panic!("real restarted PHP configuration rejected: {error:?}"));
    let network = docker.inspect_network(&network_id, None).await.unwrap();
    verify_network_profile(&network, project, &network_id, &container_id, true, &[])
        .unwrap_or_else(|error| panic!("real restarted network rejected: {error:?}"));
    // Repeat through the composed startup path, live Linux PSI/cgroup admission
    // and RuntimeControl. The preceding direct adapter is no longer reachable.
    drop(operations);
    let discovered = discover(&reader, DiscoveryConfig::default()).await.unwrap();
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
    .unwrap();
    let ledger = Ledger::new(
        Policy {
            memory_reserve_bytes: 512 * 1024 * 1024,
            max_load_per_cpu: 1.0,
            max_cpu_some_avg10: 10.0,
            max_io_some_avg10: 10.0,
            max_io_full_avg10: 10.0,
            max_memory_some_avg10: 10.0,
            max_memory_full_avg10: 10.0,
        },
        1,
        100,
    )
    .unwrap();
    let prepared = PreparedRuntime::new(
        fleet,
        docker.clone(),
        LinuxMetrics {
            cgroup_root: PathBuf::from("/sys/fs/cgroup"),
            // All lab Docker workloads live beneath this common VM scope.
            workload_scope: PathBuf::from("/sys/fs/cgroup"),
        },
        ledger,
        writer,
        StartupConfig::default(),
    )
    .unwrap();
    assert_eq!(prepared.summary().running_projects, 1);
    let pending = prepared
        .recover(
            Scheduler::new(1, 8, Duration::from_secs(5)).unwrap(),
            LabIdentity { project, owner },
            LabIdentity { project, owner },
        )
        .await
        .unwrap();
    assert_eq!(pending.summary().running, 1);
    // No HTTP/SFTP/terminal/background admissions exist in this isolated lab.
    let controller = pending.activate_after_quiescence();
    controller.stop(owner, project).await.unwrap();
    assert!(!docker
        .inspect_container(&container_id, None)
        .await
        .unwrap()
        .state
        .unwrap()
        .running
        .unwrap());
    assert_eq!(
        controller
            .start(owner, project, Duration::from_secs(5))
            .await,
        Err(ControlError::Disabled)
    );
    controller.enable(owner, project).await.unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
    loop {
        match controller
            .start(owner, project, Duration::from_secs(5))
            .await
        {
            Ok(()) => break,
            Err(ControlError::ResourceDenied | ControlError::Busy)
                if tokio::time::Instant::now() < deadline =>
            {
                // Recent compiler/image-build pressure may need to subside.
                // Keep the SAME limits; do not bypass admission for CI.
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            other => {
                panic!("real composed runtime could not resume within pressure budget: {other:?}")
            }
        }
    }
    let restarted = docker.inspect_container(&container_id, None).await.unwrap();
    let profile = verify_php_configuration(&restarted, project, owner, &policy).unwrap();
    assert!(profile.project.running);
}
