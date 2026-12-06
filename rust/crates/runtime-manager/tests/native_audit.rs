#![recursion_limit = "512"]
//! Synthetic independent policy/inspect checks, never Docker/host attestation.
#[path = "common/fleet_fixture.rs"]
mod fixture;
#[path = "common/php_fixture.rs"]
mod php;
#[path = "common/companion_fixture.rs"]
mod sftp;
use bollard::models::ImageInspect;
use fixture::{Source, NATIVE_ID};
use serde_json::json;
use std::{path::Path, process::Command};
use uuid::Uuid;
use zawertun_runtime_inspector::{
    companion_profile::CompanionError,
    discovery::{discover, DiscoveryConfig},
    native_audit::{
        unchanged_native_inventory, verify_native_snapshot, NativeAuditConfig, NativeAuditError,
        NativeAuditSummary,
    },
};
use zawertun_runtime_store::sftp::NativeSftpRecord;

const CONTAINER: &str = "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd";
fn record() -> NativeSftpRecord {
    NativeSftpRecord {
        project: sftp::project(),
        owner: sftp::owner(),
        generation: Uuid::from_u128(3),
        container_id: CONTAINER.into(),
        image_id: sftp::IMAGE.into(),
        network_name: "zawertun-sftp".into(),
        network_id: NATIVE_ID.into(),
        public_key: "ssh-ed25519 AAAA".into(),
        port: 22022,
        runtime: "php".into(),
        status: "running".into(),
        eligible: true,
        restore_mode: false,
    }
}
fn image() -> ImageInspect {
    // Deliberately independent of the container fixture, especially after mutation.
    serde_json::from_value(json!({"Id":sftp::IMAGE,"Config":{"Env":["PATH=/usr/bin:/bin"],"Entrypoint":[],"Cmd":["/start.sh"]}})).unwrap()
}
fn config() -> NativeAuditConfig<'static> {
    NativeAuditConfig {
        image_id: sftp::IMAGE,
        apparmor_profile: "docker-default",
        projects_root: Path::new(sftp::ROOT),
        secrets_root: Path::new(sftp::SECRETS),
    }
}
async fn audit(
    source: &Source,
    records: &[NativeSftpRecord],
) -> Result<NativeAuditSummary, NativeAuditError> {
    let raw = discover(source, DiscoveryConfig::default()).await.unwrap();
    verify_native_snapshot(&raw, records, &image(), &config())
}

#[tokio::test]
async fn complete_independent_native_policy_yields_metadata_only_summary() {
    let source = Source::new(true);
    assert_eq!(
        audit(&source, &[record()]).await,
        Ok(NativeAuditSummary {
            projects: 1,
            running: 1
        })
    );
}

#[tokio::test]
async fn unapproved_container_key_and_commands_do_not_become_policy() {
    let mut source = Source::new(true);
    source.containers.get_mut(CONTAINER).unwrap()["Config"]["Env"] =
        json!(["PATH=/usr/bin:/bin", "PUBLIC_KEY=ssh-ed25519 BBBB"]);
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(NativeAuditError::Profile(CompanionError::Command))
    );
    let mut source = Source::new(true);
    source.containers.get_mut(CONTAINER).unwrap()["Config"]["Cmd"] = json!(["/another-start.sh"]);
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(NativeAuditError::Profile(CompanionError::Command))
    );
}

#[tokio::test]
async fn legacy_unless_stopped_is_rejected_without_normalization() {
    let mut source = Source::new(true);
    source.containers.get_mut(CONTAINER).unwrap()["HostConfig"]["RestartPolicy"]["Name"] =
        json!("unless-stopped");
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(NativeAuditError::Profile(CompanionError::Restart))
    );
}

#[tokio::test]
async fn owner_label_and_persisted_container_image_network_port_drift_are_rejected() {
    let mut source = Source::new(true);
    source.containers.get_mut(CONTAINER).unwrap()["Config"]["Labels"]["zawertun.owner"] =
        json!(Uuid::from_u128(99).to_string());
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(NativeAuditError::Profile(CompanionError::Identity))
    );
    let source = Source::new(true);
    let mut changed = record();
    changed.container_id = "f".repeat(64);
    assert_eq!(
        audit(&source, &[changed]).await,
        Err(NativeAuditError::Identity)
    );
    let mut changed = record();
    changed.image_id = format!("sha256:{}", "f".repeat(64));
    assert_eq!(
        audit(&source, &[changed]).await,
        Err(NativeAuditError::Identity)
    );
    let mut changed = record();
    changed.network_id = "f".repeat(64);
    assert_eq!(
        audit(&source, &[changed]).await,
        Err(NativeAuditError::Profile(CompanionError::Network))
    );
    let mut changed = record();
    changed.port = 22023;
    assert_eq!(
        audit(&source, &[changed]).await,
        Err(NativeAuditError::Profile(CompanionError::Network))
    );
}

#[tokio::test]
async fn running_blocked_or_manually_stopped_owner_metadata_is_not_adoptable() {
    for (eligible, status) in [(false, "running"), (true, "stopped")] {
        let mut changed = record();
        changed.eligible = eligible;
        changed.status = status.into();
        assert_eq!(
            audit(&Source::new(true), &[changed]).await,
            Err(NativeAuditError::AccountState)
        );
    }
}

#[tokio::test]
async fn unconfigured_or_missing_native_containers_and_duplicate_policy_are_rejected() {
    assert_eq!(
        audit(&Source::new(true), &[]).await,
        Err(NativeAuditError::Identity)
    );
    assert_eq!(
        audit(&Source::new(false), &[record()]).await,
        Err(NativeAuditError::Identity)
    );
    assert_eq!(
        audit(&Source::new(true), &[record(), record()]).await,
        Err(NativeAuditError::Identity)
    );
}

#[tokio::test]
async fn global_network_peers_and_volume_driver_options_remain_strict() {
    let mut source = Source::new(true);
    source.networks.get_mut(NATIVE_ID).unwrap()["Containers"]
        ["ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"] =
        json!({"Name":"foreign-runtime"});
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(NativeAuditError::Network)
    );
    let mut source = Source::new(true);
    source
        .volumes
        .get_mut(&format!("zh-sshkeys-{}", sftp::project()))
        .unwrap()["Options"] = json!({"device":"/foreign"});
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(NativeAuditError::Volume)
    );
    let mut changed = record();
    changed.network_name = "zawertun-egress".into();
    assert_eq!(
        audit(&Source::new(true), &[changed]).await,
        Err(NativeAuditError::UnsupportedNetwork)
    );
}

#[tokio::test]
async fn immutable_approved_image_and_default_environment_are_independent() {
    let raw = discover(&Source::new(true), DiscoveryConfig::default())
        .await
        .unwrap();
    let mut approved = image();
    approved.id = Some(format!("sha256:{}", "f".repeat(64)));
    assert_eq!(
        verify_native_snapshot(&raw, &[record()], &approved, &config()),
        Err(NativeAuditError::Image)
    );
    let mut approved = image();
    approved.config.as_mut().unwrap().env =
        Some(vec!["PATH=/usr/bin:/bin".into(), "PATH=/unapproved".into()]);
    assert_eq!(
        verify_native_snapshot(&raw, &[record()], &approved, &config()),
        Err(NativeAuditError::Environment)
    );
}

#[tokio::test]
async fn second_discovery_detects_command_and_reference_changes_with_same_container_id() {
    let source = Source::new(true);
    let first = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let same = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert_eq!(
        unchanged_native_inventory(&first, &same, &[record()]),
        Ok(())
    );
    let mut changed = Source::new(true);
    changed.containers.get_mut(CONTAINER).unwrap()["Config"]["Env"] =
        json!(["PATH=/usr/bin:/bin", "PUBLIC_KEY=ssh-ed25519 BBBB"]);
    let second = discover(&changed, DiscoveryConfig::default())
        .await
        .unwrap();
    assert_eq!(
        unchanged_native_inventory(&first, &second, &[record()]),
        Err(NativeAuditError::Changed)
    );
    let mut changed = Source::new(true);
    changed.networks.get_mut(NATIVE_ID).unwrap()["Options"]
        ["com.docker.network.bridge.enable_icc"] = json!("true");
    let second = discover(&changed, DiscoveryConfig::default())
        .await
        .unwrap();
    assert_eq!(
        unchanged_native_inventory(&first, &second, &[record()]),
        Err(NativeAuditError::Changed)
    );
}

#[test]
fn executable_refuses_without_opt_in_or_private_policy_without_echoing_connection_uri() {
    let binary = env!("CARGO_BIN_EXE_zawertun-runtime-inspector");
    let sentinel = "postgres://private-user:DO_NOT_ECHO_PRIVATE_URI@invalid.invalid/private";
    for opt_in in [false, true] {
        let mut command = Command::new(binary);
        command
            .args(["--audit-native-sftp", "/definitely/not/docker.sock"])
            .env_remove("ZAWERTUN_EXPERIMENTAL_RUNTIME")
            .env("ZAWERTUN_AUDIT_DATABASE_URL", sentinel)
            .env_remove("ZAWERTUN_AUDIT_SFTP_IMAGE_ID")
            .env_remove("ZAWERTUN_AUDIT_APPARMOR_PROFILE")
            .env_remove("ZAWERTUN_AUDIT_PROJECTS_ROOT")
            .env_remove("ZAWERTUN_AUDIT_SECRETS_ROOT");
        if opt_in {
            command.env("ZAWERTUN_EXPERIMENTAL_RUNTIME", "1");
        }
        let output = command.output().unwrap();
        assert!(!output.status.success());
        let combined = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(!combined.contains("DO_NOT_ECHO_PRIVATE_URI"));
        assert!(!combined.contains(sentinel));
        assert!(output.stdout.is_empty());
        assert!(combined.contains(if opt_in {
            "missing private audit configuration"
        } else {
            "set ZAWERTUN_EXPERIMENTAL_RUNTIME=1"
        }));
    }
}

#[test]
fn executable_redacts_malformed_private_uri_and_rejects_unconfined_policy_before_database() {
    let binary = env!("CARGO_BIN_EXE_zawertun-runtime-inspector");
    // Invalid IPv6 URL cannot be used to connect even if policy validation regresses.
    let sentinel = "postgres://private-user:DO_NOT_ECHO_PRIVATE_URI@[invalid-host/private";
    for (profile, expected) in [
        ("docker-default", "invalid audit connection configuration"),
        ("unconfined", "invalid independent AppArmor policy"),
    ] {
        let output = Command::new(binary)
            .args(["--audit-native-sftp", "/definitely/not/docker.sock"])
            .env("ZAWERTUN_EXPERIMENTAL_RUNTIME", "1")
            .env("ZAWERTUN_AUDIT_DATABASE_URL", sentinel)
            .env("ZAWERTUN_AUDIT_SFTP_IMAGE_ID", sftp::IMAGE)
            .env("ZAWERTUN_AUDIT_APPARMOR_PROFILE", profile)
            .env("ZAWERTUN_AUDIT_PROJECTS_ROOT", sftp::ROOT)
            .env("ZAWERTUN_AUDIT_SECRETS_ROOT", sftp::SECRETS)
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.contains(expected));
        assert!(!stderr.contains("DO_NOT_ECHO_PRIVATE_URI"));
        assert!(!stderr.contains("private-user"));
        assert!(!stderr.contains(sentinel));
    }
}

#[tokio::test]
async fn independently_valid_mount_order_permutation_is_not_configuration_drift() {
    let source = Source::new(true);
    let first = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let mut permuted = Source::new(true);
    permuted.containers.get_mut(CONTAINER).unwrap()["Mounts"]
        .as_array_mut()
        .unwrap()
        .reverse();
    let second = discover(&permuted, DiscoveryConfig::default())
        .await
        .unwrap();
    for inventory in [&first, &second] {
        assert_eq!(
            verify_native_snapshot(inventory, &[record()], &image(), &config()),
            Ok(NativeAuditSummary {
                projects: 1,
                running: 1
            })
        );
    }
    assert_eq!(
        unchanged_native_inventory(&first, &second, &[record()]),
        Ok(())
    );
}

#[tokio::test]
async fn mount_permutation_does_not_hide_source_writability_or_mode_changes() {
    let first = discover(&Source::new(true), DiscoveryConfig::default())
        .await
        .unwrap();
    for (field, invalid) in [
        ("Source", json!("/foreign/volume/_data")),
        ("RW", json!(false)),
        ("Mode", json!("ro")),
        ("Mode", json!("z")),
    ] {
        let mut changed = Source::new(true);
        let mounts = changed.containers.get_mut(CONTAINER).unwrap()["Mounts"]
            .as_array_mut()
            .unwrap();
        mounts.reverse();
        let keys = mounts
            .iter_mut()
            .find(|mount| mount["Destination"] == "/keys")
            .unwrap();
        keys[field] = invalid;
        let second = discover(&changed, DiscoveryConfig::default())
            .await
            .unwrap();
        assert_eq!(
            unchanged_native_inventory(&first, &second, &[record()]),
            Err(NativeAuditError::Changed),
            "{field}"
        );
    }
}

#[tokio::test]
async fn mount_canonicalization_does_not_reorder_command_arguments() {
    let mut source = Source::new(true);
    source.containers.get_mut(CONTAINER).unwrap()["Config"]["Cmd"] =
        json!(["/start.sh", "--first", "--second"]);
    let mut approved = image();
    approved.config.as_mut().unwrap().cmd = Some(vec![
        "/start.sh".into(),
        "--first".into(),
        "--second".into(),
    ]);
    let first = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert!(verify_native_snapshot(&first, &[record()], &approved, &config()).is_ok());
    source.containers.get_mut(CONTAINER).unwrap()["Config"]["Cmd"] =
        json!(["/start.sh", "--second", "--first"]);
    let second = discover(&source, DiscoveryConfig::default()).await.unwrap();
    assert_eq!(
        verify_native_snapshot(&second, &[record()], &approved, &config()),
        Err(NativeAuditError::Profile(CompanionError::Command))
    );
    assert_eq!(
        unchanged_native_inventory(&first, &second, &[record()]),
        Err(NativeAuditError::Changed)
    );
}
