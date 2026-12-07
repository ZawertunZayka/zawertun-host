#![recursion_limit = "256"]
//! Synthetic inspect configuration tests, not Docker/LSM/network attestation.
use bollard::models::ContainerInspectResponse;
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;
use zawertun_resource_policy::reservations::Kind;
use zawertun_runtime_inspector::companion_profile::{
    companion_kind, verify_companion_configuration, CompanionError, ExpectedNetwork,
};
#[path = "common/companion_fixture.rs"]
mod fixture_data;
use fixture_data::*;
fn verify(
    value: Value,
    kind: Kind,
) -> Result<zawertun_runtime_inspector::companion_profile::VerifiedCompanion, CompanionError> {
    let value: ContainerInspectResponse = serde_json::from_value(value).unwrap();
    verify_companion_configuration(&value, project(), owner(), &policy(kind))
}
#[test]
fn exact_roles_use_actual_budgets_and_ownerless_legacy_identity() {
    for kind in [
        Kind::Sftp,
        Kind::Net2FtpApp,
        Kind::Net2FtpSftp,
        Kind::Net2FtpGateway,
    ] {
        let result = verify(fixture(kind), kind).unwrap();
        assert_eq!(result.kind, kind);
        assert_eq!(result.owner, owner());
        assert_eq!(result.project, project());
        assert_eq!(result.container_id, "d".repeat(64));
        assert!(result.running);
        assert_eq!(result.request.resource.project, *project().as_bytes());
        assert_eq!(result.request.resource.kind, kind);
        let mut value = fixture(kind);
        value["HostConfig"]["NanoCpus"] = json!(1);
        value["HostConfig"]["Memory"] = json!(1024);
        value["HostConfig"]["MemorySwap"] = json!(1024);
        let result = verify(value, kind).unwrap();
        assert_eq!(result.request.cpu_millis, 1);
        assert_eq!(result.request.memory_bytes, 1024);
        let mut value = fixture(kind);
        value["HostConfig"]["NanoCpus"] = json!(99_000_001);
        assert_eq!(verify(value, kind).unwrap().request.cpu_millis, 100);
        let mut value = fixture(kind);
        value["Config"]["Labels"]["zawertun.owner"] = json!(OWNER);
        assert!(verify(value, kind).is_ok());
    }
}
#[test]
fn exact_names_labels_owners_and_full_ids_are_mandatory() {
    for (field, bad) in [
        ("/Name", json!(format!("/zh-sftp-{PROJECT}-extra"))),
        ("/Id", json!("d".repeat(12))),
        ("/Id", json!("A".repeat(64))),
        ("/Config/Labels/zawertun.project", json!(OWNER)),
        ("/Config/Labels", Value::Null),
    ] {
        let mut value = fixture(Kind::Sftp);
        *value.pointer_mut(field).unwrap() = bad;
        assert!(
            matches!(verify(value, Kind::Sftp), Err(CompanionError::Identity)),
            "{field}"
        );
    }
    let mut value = fixture(Kind::Sftp);
    value["Config"]["Labels"]["zawertun.owner"] = json!(PROJECT);
    assert!(matches!(
        verify(value, Kind::Sftp),
        Err(CompanionError::Identity)
    ));
    let mut value = fixture(Kind::Net2FtpSftp);
    value["Config"]["Labels"]["zawertun.net2ftp"] = json!("app");
    assert!(matches!(
        verify(value, Kind::Net2FtpSftp),
        Err(CompanionError::Identity)
    ));
    assert_eq!(companion_kind(&format!("/zh-p-{PROJECT}"), project()), None);
    let value: ContainerInspectResponse = serde_json::from_value(fixture(Kind::Sftp)).unwrap();
    assert!(matches!(
        verify_companion_configuration(&value, Uuid::nil(), owner(), &policy(Kind::Sftp)),
        Err(CompanionError::Identity)
    ));
}
#[test]
fn unknown_or_contradictory_states_and_unbounded_limits_fail_closed() {
    for (path, bad, expected) in [
        ("/State/Status", json!("restarting"), CompanionError::State),
        ("/State/Running", json!(false), CompanionError::State),
        ("/State/Paused", Value::Null, CompanionError::State),
        ("/State/Dead", json!(true), CompanionError::State),
        ("/HostConfig/Memory", json!(0), CompanionError::Resources),
        (
            "/HostConfig/MemorySwap",
            json!(-1),
            CompanionError::Resources,
        ),
        (
            "/HostConfig/NanoCpus",
            json!(100_000_001),
            CompanionError::Resources,
        ),
        (
            "/HostConfig/PidsLimit",
            json!(25),
            CompanionError::Resources,
        ),
    ] {
        let mut value = fixture(Kind::Sftp);
        *value.pointer_mut(path).unwrap() = bad;
        assert_eq!(verify(value, Kind::Sftp).err(), Some(expected), "{path}");
    }
    let mut value = fixture(Kind::Sftp);
    value["State"]["Status"] = json!("exited");
    value["State"]["Running"] = json!(false);
    value["NetworkSettings"]["Ports"] = json!({"2222/tcp":null});
    assert!(!verify(value, Kind::Sftp).unwrap().running);
}
#[test]
fn dangerous_privileges_commands_and_unapproved_images_are_rejected() {
    for (path, bad, expected) in [
        (
            "/HostConfig/Privileged",
            json!(true),
            CompanionError::Isolation,
        ),
        (
            "/HostConfig/CapAdd",
            json!(["SYS_ADMIN"]),
            CompanionError::Isolation,
        ),
        (
            "/HostConfig/SecurityOpt",
            json!(["seccomp=unconfined"]),
            CompanionError::Isolation,
        ),
        (
            "/HostConfig/CgroupnsMode",
            json!("host"),
            CompanionError::Isolation,
        ),
        (
            "/HostConfig/PidMode",
            json!("host"),
            CompanionError::Isolation,
        ),
        (
            "/HostConfig/ReadonlyRootfs",
            json!(false),
            CompanionError::Isolation,
        ),
        (
            "/HostConfig/Runtime",
            json!("other"),
            CompanionError::Isolation,
        ),
        (
            "/Config/Cmd",
            json!(["/bin/sh", "-c", "evil"]),
            CompanionError::Command,
        ),
        (
            "/Config/Env",
            json!(["LD_PRELOAD=/srv/files/a.so"]),
            CompanionError::Command,
        ),
        (
            "/Image",
            json!("sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"),
            CompanionError::Image,
        ),
    ] {
        let mut value = fixture(Kind::Sftp);
        *value.pointer_mut(path).unwrap() = bad;
        assert_eq!(verify(value, Kind::Sftp).err(), Some(expected), "{path}");
    }
    let mut value = fixture(Kind::Net2FtpApp);
    value["HostConfig"]["CapAdd"] = json!(["CHOWN"]);
    assert!(matches!(
        verify(value, Kind::Net2FtpApp),
        Err(CompanionError::Isolation)
    ));
    let mut value = fixture(Kind::Sftp);
    value["Config"]["Env"] = json!([
        "PATH=/usr/bin:/bin",
        "PATH=/evil",
        "PUBLIC_KEY=ssh-ed25519 AAAA"
    ]);
    assert!(matches!(
        verify(value, Kind::Sftp),
        Err(CompanionError::Command)
    ));
}
#[test]
fn extra_or_cross_project_mounts_and_unsafe_tmpfs_are_rejected() {
    for (path, bad) in [
        ("/HostConfig/Binds", json!(["/:/host:rw"])),
        ("/Mounts/0/Source", json!("/another/project")),
        ("/Mounts/0/Propagation", json!("rshared")),
        ("/Mounts/1/Name", json!("other-keys")),
        ("/HostConfig/Tmpfs/~1tmp", json!("rw,exec,suid,size=1g")),
    ] {
        let mut value = fixture(Kind::Sftp);
        *value.pointer_mut(path).unwrap() = bad;
        assert!(
            matches!(verify(value, Kind::Sftp), Err(CompanionError::Mounts)),
            "{path}"
        );
    }
    let mut value = fixture(Kind::Net2FtpApp);
    value["Mounts"][0]["RW"] = json!(true);
    assert!(matches!(
        verify(value, Kind::Net2FtpApp),
        Err(CompanionError::Mounts)
    ));
    let mut value = fixture(Kind::Sftp);
    let extra = value["Mounts"][0].clone();
    value["Mounts"].as_array_mut().unwrap().push(extra);
    assert!(matches!(
        verify(value, Kind::Sftp),
        Err(CompanionError::Mounts)
    ));
}
#[test]
fn only_pinned_role_networks_and_loopback_native_port_are_permitted() {
    for (path, bad) in [
        ("/HostConfig/NetworkMode", json!("host")),
        (
            "/HostConfig/PortBindings/2222~1tcp/0/HostIp",
            json!("0.0.0.0"),
        ),
        (
            "/HostConfig/PortBindings/2222~1tcp/0/HostPort",
            json!("22023"),
        ),
        ("/NetworkSettings/Ports/2222~1tcp/0/HostIp", json!("::")),
        (
            "/NetworkSettings/Networks/zawertun-sftp/NetworkID",
            json!(NETWORK2),
        ),
    ] {
        let mut value = fixture(Kind::Sftp);
        *value.pointer_mut(path).unwrap() = bad;
        assert!(
            matches!(verify(value, Kind::Sftp), Err(CompanionError::Network)),
            "{path}"
        );
    }
    let mut value = fixture(Kind::Net2FtpGateway);
    value["NetworkSettings"]["Networks"]["foreign"] = json!({"NetworkID":NETWORK});
    assert!(matches!(
        verify(value, Kind::Net2FtpGateway),
        Err(CompanionError::Network)
    ));
    let mut value = fixture(Kind::Net2FtpApp);
    value["HostConfig"]["PortBindings"] =
        json!({"8080/tcp":[{"HostIp":"127.0.0.1","HostPort":"20000"}]});
    assert!(matches!(
        verify(value, Kind::Net2FtpApp),
        Err(CompanionError::Network)
    ));
}
#[test]
fn autonomous_restarts_and_unbounded_logs_require_handoff() {
    for (path, bad, expected) in [
        (
            "/HostConfig/RestartPolicy/Name",
            json!("unless-stopped"),
            CompanionError::Restart,
        ),
        (
            "/HostConfig/AutoRemove",
            json!(true),
            CompanionError::Restart,
        ),
        (
            "/HostConfig/LogConfig/Config/max-size",
            json!("0"),
            CompanionError::Logs,
        ),
    ] {
        let mut value = fixture(Kind::Sftp);
        *value.pointer_mut(path).unwrap() = bad;
        assert_eq!(verify(value, Kind::Sftp).err(), Some(expected), "{path}");
    }
}
#[test]
fn policy_requires_safe_roots_volume_and_explicit_native_port() {
    let value: ContainerInspectResponse = serde_json::from_value(fixture(Kind::Sftp)).unwrap();
    let mut p = policy(Kind::Sftp);
    p.projects_root = Path::new("/opt/../etc");
    assert!(matches!(
        verify_companion_configuration(&value, project(), owner(), &p),
        Err(CompanionError::Policy)
    ));
    let mut p = policy(Kind::Sftp);
    p.key_volume_mountpoint = None;
    assert!(matches!(
        verify_companion_configuration(&value, project(), owner(), &p),
        Err(CompanionError::Policy)
    ));
    let mut p = policy(Kind::Sftp);
    p.native_sftp_port = None;
    assert!(matches!(
        verify_companion_configuration(&value, project(), owner(), &p),
        Err(CompanionError::Policy)
    ));
}

#[test]
fn policy_rejects_overlapping_secret_roots_wrong_key_volume_and_aliased_network_ids() {
    let value: ContainerInspectResponse = serde_json::from_value(fixture(Kind::Sftp)).unwrap();
    let mut p = policy(Kind::Sftp);
    p.secrets_root = Path::new(ROOT);
    assert!(matches!(
        verify_companion_configuration(&value, project(), owner(), &p),
        Err(CompanionError::Policy)
    ));
    let mut p = policy(Kind::Sftp);
    p.key_volume_mountpoint = Some(Path::new("/var/lib/docker/volumes/other-project/_data"));
    assert!(matches!(
        verify_companion_configuration(&value, project(), owner(), &p),
        Err(CompanionError::Policy)
    ));
    let gateway: ContainerInspectResponse =
        serde_json::from_value(fixture(Kind::Net2FtpGateway)).unwrap();
    let mut p = policy(Kind::Net2FtpGateway);
    let duplicated = [
        ExpectedNetwork {
            name: GATEWAY[0].name,
            id: NETWORK,
        },
        ExpectedNetwork {
            name: GATEWAY[1].name,
            id: NETWORK,
        },
    ];
    p.networks = &duplicated;
    assert!(matches!(
        verify_companion_configuration(&gateway, project(), owner(), &p),
        Err(CompanionError::Policy)
    ));
}

#[test]
fn excess_environment_and_unexpected_bind_sets_are_bounded_and_rejected() {
    let mut value = fixture(Kind::Sftp);
    value["Config"]["Env"] = json!(vec!["PATH=/a"; 129]);
    assert!(matches!(
        verify(value, Kind::Sftp),
        Err(CompanionError::Command)
    ));
    let mut value = fixture(Kind::Sftp);
    value["HostConfig"]["Binds"] = json!(vec!["/:/host:rw"; 1024]);
    assert!(matches!(
        verify(value, Kind::Sftp),
        Err(CompanionError::Mounts)
    ));
}

#[test]
fn default_named_volume_z_representation_is_accepted_only_for_unlabelled_apparmor() {
    for kind in [Kind::Sftp, Kind::Net2FtpSftp] {
        let mut value = fixture(kind);
        value["Mounts"][1]["Mode"] = json!("z");
        assert!(verify(value.clone(), kind).is_ok());
        value["ProcessLabel"] = json!("");
        value["MountLabel"] = json!("");
        assert!(verify(value, kind).is_ok());
    }
}

#[test]
fn named_volume_z_does_not_ignore_selinux_labels_or_selinux_expectations() {
    for label in ["ProcessLabel", "MountLabel"] {
        let mut value = fixture(Kind::Sftp);
        value["Mounts"][1]["Mode"] = json!("z");
        value[label] = json!("system_u:object_r:container_file_t:s0:c1,c2");
        assert!(matches!(
            verify(value, Kind::Sftp),
            Err(CompanionError::Mounts)
        ));
    }
    let process = "system_u:system_r:container_t:s0:c1,c2";
    let mount = "system_u:object_r:container_file_t:s0:c1,c2";
    let mut value = fixture(Kind::Sftp);
    value["ProcessLabel"] = json!(process);
    value["MountLabel"] = json!(mount);
    let mut expected = policy(Kind::Sftp);
    expected.lsm =
        zawertun_runtime_inspector::php_profile::LsmExpectation::Selinux { process, mount };
    let normal: ContainerInspectResponse = serde_json::from_value(value.clone()).unwrap();
    assert!(verify_companion_configuration(&normal, project(), owner(), &expected).is_ok());
    value["Mounts"][1]["Mode"] = json!("z");
    let relabelled: ContainerInspectResponse = serde_json::from_value(value).unwrap();
    assert!(matches!(
        verify_companion_configuration(&relabelled, project(), owner(), &expected),
        Err(CompanionError::Mounts)
    ));
}

#[test]
fn volume_representation_compatibility_does_not_accept_other_modes_or_bind_relabelling() {
    for mode in [
        "rw,z", "z,rw", "Z", "ro", "rw", "ro,z", "z,ro", "z,foo", " z", "z ",
    ] {
        let mut value = fixture(Kind::Sftp);
        value["Mounts"][1]["Mode"] = json!(mode);
        assert!(
            matches!(verify(value, Kind::Sftp), Err(CompanionError::Mounts)),
            "{mode}"
        );
    }
    let mut value = fixture(Kind::Sftp);
    value["Mounts"][0]["Mode"] = json!("z");
    assert!(matches!(
        verify(value, Kind::Sftp),
        Err(CompanionError::Mounts)
    ));
    let mut value = fixture(Kind::Sftp);
    value["Mounts"][1]["Mode"] = json!("z");
    let binding = value["HostConfig"]["Binds"][1].as_str().unwrap().to_owned();
    value["HostConfig"]["Binds"][1] = json!(format!("{binding}:z"));
    assert!(matches!(
        verify(value, Kind::Sftp),
        Err(CompanionError::Mounts)
    ));
}

#[test]
fn default_volume_z_retains_name_source_rw_driver_and_propagation_checks() {
    for (field, invalid) in [
        ("Name", json!("foreign-volume")),
        ("Source", json!("/foreign/volume/_data")),
        ("RW", json!(false)),
        ("Driver", json!("foreign-driver")),
        ("Propagation", json!("rshared")),
    ] {
        let mut value = fixture(Kind::Sftp);
        value["Mounts"][1]["Mode"] = json!("z");
        value["Mounts"][1][field] = invalid;
        assert!(
            matches!(verify(value, Kind::Sftp), Err(CompanionError::Mounts)),
            "{field}"
        );
    }
}
