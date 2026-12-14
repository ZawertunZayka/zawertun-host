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

fn approved_record() -> zawertun_runtime_store::php::ApprovedPhpRecord {
    zawertun_runtime_store::php::ApprovedPhpRecord {
        project: record(),
        generation: Uuid::from_u128(4),
        image_id: php::IMAGE.into(),
        network_id: php::NETWORK.into(),
        nano_cpus: 250_000_000,
        pids_limit: 64,
        restore_mode: false,
        start_requested: true,
    }
}
async fn approved_audit(
    source: &Source,
    record: zawertun_runtime_store::php::ApprovedPhpRecord,
) -> Result<PhpAuditSummary, PhpAuditError> {
    let inventory = discover(source, DiscoveryConfig::default()).await.unwrap();
    let networks = parse_network_pins(&format!("{}={},-,-", php::project(), php::NETWORK)).unwrap();
    let config = PhpAuditConfig {
        image_id: php::IMAGE,
        apparmor_profile: "docker-default",
        projects_root: Path::new(php::ROOT),
        networks: &networks,
    };
    let image = serde_json::from_value(json!({"Id":php::IMAGE,"Config":{"Entrypoint":["docker-php-entrypoint"],"Cmd":["/bin/sh","-c","php-fpm -D && exec nginx"],"Env":["PATH=/usr/local/bin:/usr/bin:/bin"]}})).unwrap();
    zawertun_runtime_inspector::php_audit::verify_approved_php_snapshot(
        &inventory,
        &[record],
        &image,
        &config,
    )
}
#[tokio::test]
async fn approved_recipe_requires_independent_pins_and_exact_resources() {
    assert!(approved_audit(&source(), approved_record()).await.is_ok());
    for field in ["generation", "image", "network", "cpu", "pids", "flags"] {
        let mut record = approved_record();
        match field {
            "generation" => record.generation = Uuid::nil(),
            "image" => record.image_id = format!("sha256:{}", "b".repeat(64)),
            "network" => record.network_id = "e".repeat(64),
            "cpu" => record.nano_cpus = 125_000_000,
            "pids" => record.pids_limit = 32,
            _ => record.restore_mode = true,
        }
        assert_eq!(
            approved_audit(&source(), record).await,
            Err(PhpAuditError::Policy),
            "{field}"
        );
    }
    // Under-ceiling daemon drift still disagrees with exact approved recipe.
    let mut changed = source();
    changed.containers.get_mut(&"c".repeat(64)).unwrap()["HostConfig"]["NanoCpus"] =
        json!(125000000);
    assert!(audit(&changed, &[record()]).await.is_ok());
    assert_eq!(
        approved_audit(&changed, approved_record()).await,
        Err(PhpAuditError::Policy)
    );
    let mut restored = approved_record();
    restored.restore_mode = true;
    restored.start_requested = false;
    assert!(approved_audit(&source(), restored).await.is_ok());
}

#[tokio::test]
async fn pending_stop_never_hides_an_unapproved_recipe_or_network() {
    let mut record = approved_record();
    record.project.intent.desired = Desired::ManualStopped;
    assert_eq!(
        approved_audit(&source(), record.clone()).await,
        Err(PhpAuditError::AccountState)
    );
    let mut drift = record.clone();
    drift.nano_cpus = 125_000_000;
    assert_eq!(
        approved_audit(&source(), drift).await,
        Err(PhpAuditError::Policy)
    );
    let mut changed = source();
    changed.networks.get_mut(php::NETWORK).unwrap()["Internal"] = json!(false);
    assert_eq!(
        approved_audit(&changed, record).await,
        Err(PhpAuditError::Network)
    );
}
