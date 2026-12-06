#![recursion_limit = "512"]
//! Synthetic metadata component checks, not host isolation or fleet acceptance.
#[path = "common/fleet_fixture.rs"]
mod fixture;
#[path = "common/php_fixture.rs"]
mod php;
#[path = "common/companion_fixture.rs"]
mod sftp;
use fixture::Source;
use serde_json::json;
use std::{path::Path, process::Command};
use uuid::Uuid;
use zawertun_runtime_inspector::{
    discovery::{discover, DiscoveryConfig},
    php_audit::{
        parse_network_pins, unchanged_php_inventory, verify_php_snapshot, PhpAuditConfig,
        PhpAuditError, PhpAuditSummary,
    },
    php_profile::PhpProfileError,
};
use zawertun_runtime_store::{php::PhpRecord, Desired, Intent, Version};
fn record() -> PhpRecord {
    PhpRecord {
        intent: Intent {
            project: php::project(),
            owner: php::owner(),
            desired: Desired::Enabled,
            version: Version {
                epoch: Uuid::from_u128(3),
                revision: 1,
            },
            eligible: true,
        },
        container_id: "c".repeat(64),
        slug: "school-site".into(),
        memory_mib: 128,
        storage_mib: 500,
    }
}
fn source() -> Source {
    let mut source = Source::new(false);
    source.containers.get_mut(&"c".repeat(64)).unwrap()["Config"]["Env"] = json!([
        "HOME=/var/www/html",
        "PATH=/usr/local/bin:/usr/bin:/bin",
        "PS1=project@school-site:/var/www/html$ "
    ]);
    source
}
async fn audit(source: &Source, records: &[PhpRecord]) -> Result<PhpAuditSummary, PhpAuditError> {
    let inventory = discover(source, DiscoveryConfig::default()).await.unwrap();
    let networks = parse_network_pins(&format!("{}={},-,-", php::project(), php::NETWORK)).unwrap();
    let config = PhpAuditConfig {
        image_id: php::IMAGE,
        apparmor_profile: "docker-default",
        projects_root: Path::new(php::ROOT),
        networks: &networks,
    };
    let image = serde_json::from_value(json!({"Id":php::IMAGE,"Config":{"Entrypoint":["docker-php-entrypoint"],"Cmd":["/bin/sh","-c","php-fpm -D && exec nginx"],"Env":["PATH=/usr/local/bin:/usr/bin:/bin"]}})).unwrap();
    verify_php_snapshot(&inventory, records, &image, &config)
}
#[test]
fn private_network_parser_is_bounded_and_rejects_ambiguous_policy() {
    assert!(parse_network_pins("").unwrap().is_empty());
    let row = format!("{}={},-,-", php::project(), php::NETWORK);
    assert_eq!(parse_network_pins(&row).unwrap().len(), 1);
    for value in [
        format!("{row};{row}"),
        format!("{}={},-,-", Uuid::nil(), php::NETWORK),
        format!("{}={},bad,-", php::project(), php::NETWORK),
        format!(
            "{}={},{},{}",
            php::project(),
            php::NETWORK,
            "d".repeat(64),
            "d".repeat(64)
        ),
        "x".repeat(32769),
        format!("{row};"),
    ] {
        assert_eq!(
            parse_network_pins(&value).err(),
            Some(PhpAuditError::Policy)
        );
    }
}
#[tokio::test]
async fn authoritative_php_policy_yields_counts_without_writer_readiness() {
    assert_eq!(
        audit(&source(), &[record()]).await,
        Ok(PhpAuditSummary {
            projects: 1,
            running: 1
        })
    );
}
#[tokio::test]
async fn blocked_or_manually_stopped_running_projects_are_rejected() {
    let mut record = record();
    record.intent.eligible = false;
    assert_eq!(
        audit(&source(), &[record.clone()]).await,
        Err(PhpAuditError::AccountState)
    );
    record.intent.eligible = true;
    record.intent.desired = Desired::ManualStopped;
    assert_eq!(
        audit(&source(), &[record]).await,
        Err(PhpAuditError::AccountState)
    );
}
#[tokio::test]
async fn missing_or_unapproved_php_containers_and_resource_drift_are_rejected() {
    assert_eq!(audit(&source(), &[]).await, Err(PhpAuditError::Policy));
    let mut changed = record();
    changed.container_id = "f".repeat(64);
    assert_eq!(
        audit(&source(), &[changed]).await,
        Err(PhpAuditError::Identity)
    );
    let mut changed = record();
    changed.memory_mib = 64;
    assert_eq!(
        audit(&source(), &[changed]).await,
        Err(PhpAuditError::Policy)
    );
}
#[tokio::test]
async fn image_defaults_and_database_slug_cannot_be_inferred_from_container() {
    let mut source = source();
    source.containers.get_mut(&"c".repeat(64)).unwrap()["Config"]["Cmd"] = json!(["malicious"]);
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(PhpAuditError::Profile(PhpProfileError::Command))
    );
    let mut changed = record();
    changed.slug = "another-project".into();
    assert_eq!(
        audit(&self::source(), &[changed]).await,
        Err(PhpAuditError::Profile(PhpProfileError::Command))
    );
}
#[tokio::test]
async fn unapproved_network_members_are_rejected_and_second_snapshot_is_fenced() {
    let mut source = source();
    let first = discover(&source, DiscoveryConfig::default()).await.unwrap();
    source.networks.get_mut(php::NETWORK).unwrap()["Containers"]["d".repeat(64)] =
        json!({"Name":"zh-caddy"});
    assert_eq!(
        audit(&source, &[record()]).await,
        Err(PhpAuditError::Network)
    );
    let second = discover(&source, DiscoveryConfig::default()).await.unwrap();
    let networks = parse_network_pins(&format!("{}={},-,-", php::project(), php::NETWORK)).unwrap();
    let config = PhpAuditConfig {
        image_id: php::IMAGE,
        apparmor_profile: "docker-default",
        projects_root: Path::new(php::ROOT),
        networks: &networks,
    };
    assert_eq!(
        unchanged_php_inventory(&first, &second, &[record()], &config),
        Err(PhpAuditError::Changed)
    );
}
#[test]
fn executable_refuses_missing_private_policy_without_echoing_credentials() {
    let output = Command::new(env!("CARGO_BIN_EXE_zawertun-runtime-inspector"))
        .env_clear()
        .env("ZAWERTUN_EXPERIMENTAL_RUNTIME", "1")
        .env(
            "ZAWERTUN_AUDIT_DATABASE_URL",
            "postgres://sentinel:private-password@localhost/example",
        )
        .args(["--audit-php", "/no-docker.sock"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("missing private audit configuration"));
    assert!(!stderr.contains("sentinel") && !stderr.contains("private-password"));
}
