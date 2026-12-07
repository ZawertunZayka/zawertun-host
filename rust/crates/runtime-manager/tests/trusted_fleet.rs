#![recursion_limit = "512"]
#[path = "common/fleet_fixture.rs"]
mod fixture;
#[path = "common/php_fixture.rs"]
mod php;
#[path = "common/companion_fixture.rs"]
mod sftp;
use bollard::models::ImageInspect;
use fixture::{Source, NATIVE_ID};
use serde_json::json;
use std::path::Path;
use uuid::Uuid;
use zawertun_runtime_inspector::{
    discovery::{discover, DiscoveryConfig},
    native_audit::NativeAuditConfig,
    php_audit::{parse_network_pins, PhpAuditConfig},
    trusted_fleet::{collect_trusted_fleet, TrustedFleetError},
};
use zawertun_runtime_store::{php::PhpRecord, sftp::NativeSftpRecord, Desired, Intent, Version};
const SFTP_IMAGE: &str = "sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
fn project() -> PhpRecord {
    PhpRecord {
        intent: Intent {
            project: php::project(),
            owner: php::owner(),
            desired: Desired::Enabled,
            version: Version {
                epoch: Uuid::from_u128(3),
                revision: 0,
            },
            eligible: true,
        },
        container_id: "c".repeat(64),
        slug: "school-site".into(),
        memory_mib: 128,
        storage_mib: 500,
    }
}
fn native() -> NativeSftpRecord {
    NativeSftpRecord {
        project: php::project(),
        owner: php::owner(),
        generation: Uuid::from_u128(4),
        container_id: "d".repeat(64),
        image_id: SFTP_IMAGE.into(),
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
fn source(native: bool) -> Source {
    let mut source = Source::new(native);
    source.containers.get_mut(&"c".repeat(64)).unwrap()["Config"]["Env"] = json!([
        "HOME=/var/www/html",
        "PATH=/usr/local/bin:/usr/bin:/bin",
        "PS1=project@school-site:/var/www/html$ "
    ]);
    if native {
        source.containers.get_mut(&"d".repeat(64)).unwrap()["Image"] = json!(SFTP_IMAGE);
    }
    source
}
fn php_image() -> ImageInspect {
    serde_json::from_value(json!({"Id":php::IMAGE,"Config":{"Entrypoint":["docker-php-entrypoint"],"Cmd":["/bin/sh","-c","php-fpm -D && exec nginx"],"Env":["PATH=/usr/local/bin:/usr/bin:/bin"]}})).unwrap()
}
fn native_image() -> ImageInspect {
    serde_json::from_value(json!({"Id":SFTP_IMAGE,"Config":{"Entrypoint":[],"Cmd":["/start.sh"],"Env":["PATH=/usr/bin:/bin"]}})).unwrap()
}
async fn collect(
    source: &Source,
    records: &[NativeSftpRecord],
    with_native: bool,
) -> Result<(usize, usize), TrustedFleetError> {
    let inventory = discover(source, DiscoveryConfig::default()).await.unwrap();
    let networks = parse_network_pins(&format!("{}={},-,-", php::project(), php::NETWORK)).unwrap();
    let php_config = PhpAuditConfig {
        image_id: php::IMAGE,
        apparmor_profile: "docker-default",
        projects_root: Path::new(php::ROOT),
        networks: &networks,
    };
    let native_config = NativeAuditConfig {
        image_id: SFTP_IMAGE,
        apparmor_profile: "docker-default",
        projects_root: Path::new(php::ROOT),
        secrets_root: Path::new(sftp::SECRETS),
    };
    let image = native_image();
    let fleet = collect_trusted_fleet(
        &inventory,
        &[project()],
        &php_image(),
        &php_config,
        records,
        with_native.then_some((&image, &native_config)),
    )?;
    Ok((fleet.projects().len(), fleet.companions().len()))
}
#[tokio::test]
async fn produces_sealed_fleet_with_optional_native_sftp() {
    assert_eq!(collect(&source(false), &[], false).await, Ok((1, 0)));
    assert_eq!(collect(&source(true), &[native()], true).await, Ok((1, 1)));
}
#[tokio::test]
async fn missing_native_policy_cannot_hide_discovered_companion() {
    assert_eq!(
        collect(&source(true), &[], false).await,
        Err(TrustedFleetError::Policy)
    );
    assert_eq!(
        collect(&source(true), &[native()], false).await,
        Err(TrustedFleetError::Policy)
    );
}
#[tokio::test]
async fn cross_source_identity_and_admission_drift_are_rejected() {
    let baseline = native();
    for record in [
        NativeSftpRecord {
            owner: Uuid::from_u128(999),
            ..baseline.clone()
        },
        NativeSftpRecord {
            project: Uuid::from_u128(999),
            ..baseline.clone()
        },
        NativeSftpRecord {
            runtime: "static".into(),
            ..baseline.clone()
        },
        NativeSftpRecord {
            status: "stopped".into(),
            ..baseline.clone()
        },
        NativeSftpRecord {
            eligible: false,
            ..baseline.clone()
        },
    ] {
        assert_eq!(
            collect(&source(true), &[record], true).await,
            Err(TrustedFleetError::Policy)
        );
    }
}
#[tokio::test]
async fn unapproved_key_and_experimental_net2ftp_never_become_trusted_policy() {
    let mut changed = source(true);
    changed.containers.get_mut(&"d".repeat(64)).unwrap()["Config"]["Env"] =
        json!(["PATH=/usr/bin:/bin", "PUBLIC_KEY=ssh-ed25519 BBBB"]);
    assert!(matches!(
        collect(&changed, &[native()], true).await,
        Err(TrustedFleetError::Native(_))
    ));
    let mut changed = source(true);
    let app = changed.containers.get_mut(&"d".repeat(64)).unwrap();
    app["Name"] = json!(format!("/zh-n2f-{}", php::project()));
    app["Config"]["Labels"]["zawertun.net2ftp"] = json!("app");
    app["Mounts"] = json!([]);
    assert_eq!(
        collect(&changed, &[native()], true).await,
        Err(TrustedFleetError::Policy)
    );
}
