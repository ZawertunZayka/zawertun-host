#![recursion_limit = "256"]
//! Configuration validation only: these are synthetic Docker inspect fixtures,
//! not kernel isolation, real-daemon compatibility or cgroup enforcement tests.
use bollard::models::ContainerInspectResponse;
use serde_json::{json, Value};
use std::path::Path;
use zawertun_runtime_inspector::{
    inventory::ProfileError,
    php_profile::{verify_php_configuration, LsmExpectation, PhpProfileError},
};

#[path = "common/php_fixture.rs"]
mod fixture_data;
use fixture_data::*;
fn decode(value: Value) -> ContainerInspectResponse {
    serde_json::from_value(value).unwrap()
}
fn rejects(path: &str, replacement: Value, expected: PhpProfileError) {
    let mut value = fixture();
    *value
        .pointer_mut(path)
        .unwrap_or_else(|| panic!("Unknown fixture path {path}")) = replacement;
    assert_eq!(
        verify_php_configuration(&decode(value), project(), owner(), &policy()).err(),
        Some(expected),
        "{path}"
    );
}

#[test]
fn accepts_exact_app_armor_and_selinux_profiles_and_preserves_resource_identity() {
    let value = decode(fixture());
    let profile = verify_php_configuration(&value, project(), owner(), &policy()).unwrap();
    assert_eq!(profile.container_id, "c".repeat(64));
    assert_eq!(profile.project.project, project());
    assert_eq!(profile.project.owner, owner());
    assert_eq!(profile.project.request.memory_bytes, 134217728);
    assert_eq!(profile.project.request.cpu_millis, 250);
    assert_eq!(profile.pids_limit, 64);
    assert!(profile.project.running);
    let mut selinux = policy();
    selinux.lsm = LsmExpectation::Selinux {
        process: PROCESS_LABEL,
        mount: MOUNT_LABEL,
    };
    let mut selinux_value = fixture();
    selinux_value["AppArmorProfile"] = json!("");
    assert!(verify_php_configuration(&decode(selinux_value), project(), owner(), &selinux).is_ok());
    for status in ["created", "exited"] {
        let mut stopped = fixture();
        stopped["State"]["Running"] = json!(false);
        stopped["State"]["Status"] = json!(status);
        assert!(
            !verify_php_configuration(&decode(stopped), project(), owner(), &policy())
                .unwrap()
                .project
                .running
        );
    }
}

#[test]
fn requires_pinned_image_and_delegates_identity_and_resource_rejection() {
    rejects(
        "/Image",
        json!("sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"),
        PhpProfileError::Image,
    );
    rejects("/Image", Value::Null, PhpProfileError::Image);
    rejects(
        "/Id",
        json!("c".repeat(12)),
        PhpProfileError::Resource(ProfileError::Identity),
    );
    rejects(
        "/Config/Labels/zawertun.owner",
        json!(project()),
        PhpProfileError::Resource(ProfileError::Identity),
    );
    rejects(
        "/HostConfig/Memory",
        json!(0),
        PhpProfileError::Resource(ProfileError::Resources),
    );
    rejects(
        "/HostConfig/MemorySwap",
        json!(-1),
        PhpProfileError::Resource(ProfileError::Resources),
    );
    rejects(
        "/HostConfig/PidsLimit",
        json!(-1),
        PhpProfileError::Resource(ProfileError::Resources),
    );
    rejects(
        "/State/Status",
        json!("restarting"),
        PhpProfileError::Resource(ProfileError::State),
    );
}

#[test]
fn rejects_privilege_namespace_and_security_option_escape_attempts() {
    for (path, replacement) in [
        ("/Config/User", json!("root")),
        ("/Config/WorkingDir", json!("/")),
        ("/HostConfig/ReadonlyRootfs", json!(false)),
        ("/HostConfig/ReadonlyRootfs", Value::Null),
        ("/HostConfig/Privileged", json!(true)),
        ("/HostConfig/Privileged", Value::Null),
        ("/HostConfig/OomKillDisable", json!(true)),
        ("/HostConfig/CapDrop", json!([])),
        ("/HostConfig/CapAdd", json!(["SYS_ADMIN"])),
        ("/HostConfig/SecurityOpt", json!([])),
        (
            "/HostConfig/SecurityOpt",
            json!(["no-new-privileges:true", "seccomp=unconfined"]),
        ),
        (
            "/HostConfig/SecurityOpt",
            json!(["no-new-privileges:true", "apparmor=unconfined"]),
        ),
        (
            "/HostConfig/SecurityOpt",
            json!(["no-new-privileges:true", "label:disable"]),
        ),
        ("/HostConfig/CgroupnsMode", json!("host")),
        ("/HostConfig/CgroupnsMode", Value::Null),
        ("/HostConfig/IpcMode", json!("host")),
        ("/HostConfig/IpcMode", json!("container:other")),
        ("/HostConfig/PidMode", json!("host")),
        ("/HostConfig/UTSMode", json!("host")),
        ("/HostConfig/UsernsMode", json!("host")),
        ("/HostConfig/Runtime", json!("custom-hook")),
        (
            "/HostConfig/Devices",
            json!([{"PathOnHost":"/dev/kvm","PathInContainer":"/dev/kvm","CgroupPermissions":"rwm"}]),
        ),
        (
            "/HostConfig/DeviceRequests",
            json!([{"Driver":"nvidia","Count":1}]),
        ),
        ("/HostConfig/DeviceCgroupRules", json!(["a *:* rwm"])),
        ("/HostConfig/GroupAdd", json!(["0"])),
        ("/HostConfig/Sysctls", json!({"net.ipv4.ip_forward":"1"})),
        ("/AppArmorProfile", json!("unconfined")),
        ("/AppArmorProfile", Value::Null),
    ] {
        rejects(path, replacement, PhpProfileError::Isolation);
    }
}

#[test]
fn selinux_requires_both_exact_expected_labels_and_app_armor_policy_cannot_be_unconfined() {
    let mut selinux = policy();
    selinux.lsm = LsmExpectation::Selinux {
        process: PROCESS_LABEL,
        mount: MOUNT_LABEL,
    };
    for path in ["/ProcessLabel", "/MountLabel"] {
        let mut value = fixture();
        *value.pointer_mut(path).unwrap() = json!("system_u:object_r:container_file_t:s0");
        assert_eq!(
            verify_php_configuration(&decode(value), project(), owner(), &selinux).err(),
            Some(PhpProfileError::Isolation)
        );
    }
    for name in ["", "unconfined", "docker-default\n", "unconfined-custom"] {
        let mut value = fixture();
        value["AppArmorProfile"] = json!(name);
        let mut bad = policy();
        bad.lsm = LsmExpectation::AppArmor(name);
        assert_eq!(
            verify_php_configuration(&decode(value), project(), owner(), &bad).err(),
            Some(PhpProfileError::Isolation)
        );
    }
}

#[test]
fn rejects_foreign_extra_and_shared_mounts_and_unsafe_tmpfs() {
    for (path, replacement) in [
        ("/HostConfig/Binds", json!(["/:/var/www/html:rw"])),
        (
            "/HostConfig/Binds",
            json!([format!("{ROOT}/{}:/var/www/html:rw,z", project())]),
        ),
        (
            "/HostConfig/Mounts",
            json!([{"Type":"bind","Source":"/","Target":"/host"}]),
        ),
        ("/HostConfig/VolumesFrom", json!(["other:ro"])),
        ("/Config/Volumes", json!({"/secret":{}})),
        ("/HostConfig/VolumeDriver", json!("custom")),
        ("/HostConfig/ContainerIDFile", json!("/host/file")),
        (
            "/HostConfig/Tmpfs",
            json!({"/tmp":"rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000", "/host":"rw"}),
        ),
        (
            "/HostConfig/Tmpfs/~1tmp",
            json!("rw,exec,nosuid,nodev,size=32m,uid=1000,gid=1000"),
        ),
        (
            "/HostConfig/Tmpfs/~1tmp",
            json!("rw,noexec,nosuid,nodev,size=2g,uid=1000,gid=1000"),
        ),
        (
            "/HostConfig/Tmpfs/~1tmp",
            json!("rw,noexec,nosuid,nodev,size=32m,uid=0,gid=0"),
        ),
        ("/Mounts/0/Source", json!(format!("{ROOT}/{}", owner()))),
        ("/Mounts/0/Destination", json!("/run/docker.sock")),
        ("/Mounts/0/Propagation", json!("rshared")),
        ("/Mounts/0/Propagation", Value::Null),
        ("/Mounts/0/Mode", json!("rw,shared")),
        ("/Mounts/0/RW", json!(false)),
        ("/Mounts/0/Type", json!("volume")),
        ("/Mounts", json!([])),
        ("/Mounts", Value::Null),
    ] {
        rejects(path, replacement, PhpProfileError::Mounts);
    }
    let mut value = fixture();
    let repeated = value["Mounts"][0].clone();
    value["Mounts"].as_array_mut().unwrap().push(repeated);
    assert_eq!(
        verify_php_configuration(&decode(value), project(), owner(), &policy()).err(),
        Some(PhpProfileError::Mounts)
    );
    let mut value = fixture();
    value["Mounts"].as_array_mut().unwrap().push(json!({"Type":"bind","Source":"/var/run/docker.sock","Destination":"/docker.sock","RW":true,"Mode":"rw","Propagation":"rprivate"}));
    assert_eq!(
        verify_php_configuration(&decode(value), project(), owner(), &policy()).err(),
        Some(PhpProfileError::Mounts)
    );
}

#[test]
fn accepts_only_optional_matching_reported_tmpfs_and_unpublished_image_ports() {
    let mut value = fixture();
    value["Mounts"]
        .as_array_mut()
        .unwrap()
        .push(json!({"Type":"tmpfs","Source":"","Destination":"/tmp","RW":true,"Propagation":""}));
    assert!(
        verify_php_configuration(&decode(value.clone()), project(), owner(), &policy()).is_ok()
    );
    value["Mounts"]
        .as_array_mut()
        .unwrap()
        .push(json!({"Type":"tmpfs","Source":"","Destination":"/tmp","RW":true,"Propagation":""}));
    assert_eq!(
        verify_php_configuration(&decode(value), project(), owner(), &policy()).err(),
        Some(PhpProfileError::Mounts)
    );
}

#[test]
fn rejects_host_cross_project_networks_and_any_published_port() {
    for (path, replacement) in [
        ("/HostConfig/NetworkMode", json!("host")),
        (
            "/HostConfig/NetworkMode",
            json!(format!("zh-net-{}", owner())),
        ),
        ("/HostConfig/PublishAllPorts", json!(true)),
        ("/HostConfig/PublishAllPorts", Value::Null),
        (
            "/HostConfig/PortBindings",
            json!({"80/tcp":[{"HostIp":"127.0.0.1","HostPort":"8080"}]}),
        ),
        ("/HostConfig/Links", json!(["database:db"])),
        (
            "/HostConfig/ExtraHosts",
            json!(["metadata:169.254.169.254"]),
        ),
        (
            "/NetworkSettings/Networks",
            json!({format!("zh-net-{}",owner()):{"NetworkID":NETWORK}}),
        ),
        (
            "/NetworkSettings/Networks",
            json!({format!("zh-net-{}",project()):{"NetworkID":NETWORK},"infrastructure":{"NetworkID":"d".repeat(64)}}),
        ),
        (
            "/NetworkSettings/Networks",
            json!({format!("zh-net-{}",project()):{"NetworkID":"d".repeat(64)}}),
        ),
        ("/NetworkSettings/Networks", Value::Null),
        (
            "/NetworkSettings/Ports",
            json!({"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"8080"}]}),
        ),
    ] {
        rejects(path, replacement, PhpProfileError::Network);
    }
}

#[test]
fn rejects_autonomous_restart_removal_and_unbounded_logs() {
    for (path, replacement, error) in [
        (
            "/HostConfig/RestartPolicy/Name",
            json!("unless-stopped"),
            PhpProfileError::Restart,
        ),
        (
            "/HostConfig/RestartPolicy/Name",
            json!("always"),
            PhpProfileError::Restart,
        ),
        (
            "/HostConfig/RestartPolicy/MaximumRetryCount",
            json!(1),
            PhpProfileError::Restart,
        ),
        (
            "/HostConfig/RestartPolicy",
            Value::Null,
            PhpProfileError::Restart,
        ),
        (
            "/HostConfig/AutoRemove",
            json!(true),
            PhpProfileError::Restart,
        ),
        (
            "/HostConfig/AutoRemove",
            Value::Null,
            PhpProfileError::Restart,
        ),
        (
            "/HostConfig/LogConfig/Type",
            json!("syslog"),
            PhpProfileError::Logs,
        ),
        (
            "/HostConfig/LogConfig/Config/max-size",
            json!("1g"),
            PhpProfileError::Logs,
        ),
        (
            "/HostConfig/LogConfig/Config/max-file",
            json!("200"),
            PhpProfileError::Logs,
        ),
        (
            "/HostConfig/LogConfig/Config",
            json!({"max-size":"5m","max-file":"2","syslog-address":"tcp://host:514"}),
            PhpProfileError::Logs,
        ),
        ("/HostConfig/LogConfig", Value::Null, PhpProfileError::Logs),
    ] {
        rejects(path, replacement, error);
    }
}

#[test]
fn policy_rejects_noncanonical_root_and_unpinned_identifiers() {
    let value = decode(fixture());
    for root in [
        "/",
        "relative/projects",
        "/opt/projects/../other",
        "/opt/projects/",
        "/opt/projects:ro",
        "/opt/projects\\escape",
        "/opt/projects\n",
    ] {
        let mut bad = policy();
        bad.projects_root = Path::new(root);
        assert_eq!(
            verify_php_configuration(&value, project(), owner(), &bad).err(),
            Some(PhpProfileError::Policy),
            "{root}"
        );
    }
    for image in [
        "zawertun/php:local",
        "sha256:abcd",
        "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    ] {
        let mut bad = policy();
        bad.image_id = image;
        assert_eq!(
            verify_php_configuration(&value, project(), owner(), &bad).err(),
            Some(PhpProfileError::Policy)
        );
    }
    for network in [
        "short",
        "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    ] {
        let mut bad = policy();
        bad.network_id = network;
        assert_eq!(
            verify_php_configuration(&value, project(), owner(), &bad).err(),
            Some(PhpProfileError::Policy)
        );
    }
}

#[test]
fn baseline_proc_and_sys_protection_cannot_be_removed_but_extra_protection_is_allowed() {
    for key in ["MaskedPaths", "ReadonlyPaths"] {
        let mut missing = fixture();
        missing["HostConfig"][key].as_array_mut().unwrap().remove(0);
        assert_eq!(
            verify_php_configuration(&decode(missing), project(), owner(), &policy()).err(),
            Some(PhpProfileError::Isolation),
            "{key}"
        );
        let mut extra = fixture();
        extra["HostConfig"][key]
            .as_array_mut()
            .unwrap()
            .push(json!("/extra-protected-path"));
        assert!(verify_php_configuration(&decode(extra), project(), owner(), &policy()).is_ok());
    }
}

#[test]
fn reported_tmpfs_cannot_contradict_safety_options() {
    for options in [
        "rw,exec,suid",
        "rw,noexec,nosuid,nodev,size=2g",
        "rw,noexec,nosuid,nodev,size=32m,uid=0,gid=0",
    ] {
        let mut value = fixture();
        value["Mounts"].as_array_mut().unwrap().push(json!({"Type":"tmpfs","Source":"","Destination":"/tmp","RW":true,"Mode":options,"Propagation":""}));
        assert_eq!(
            verify_php_configuration(&decode(value), project(), owner(), &policy()).err(),
            Some(PhpProfileError::Mounts)
        );
    }
}

#[test]
fn rejects_oom_protection_and_realtime_cpu_privileges() {
    for (field, invalid) in [
        ("OomScoreAdj", -1000),
        ("CpuRealtimePeriod", 100000),
        ("CpuRealtimeRuntime", 95000),
    ] {
        let mut value = fixture();
        value["HostConfig"][field] = json!(invalid);
        assert_eq!(
            verify_php_configuration(&decode(value), project(), owner(), &policy()).err(),
            Some(PhpProfileError::Isolation),
            "{field}"
        );
    }
}

#[test]
fn accepts_unset_oom_disable_from_cgroups_v2_but_never_enabled() {
    for value in [Value::Null, json!(false)] {
        let mut input = fixture();
        input["HostConfig"]["OomKillDisable"] = value;
        assert!(verify_php_configuration(&decode(input), project(), owner(), &policy()).is_ok());
    }
    rejects(
        "/HostConfig/OomKillDisable",
        json!(true),
        PhpProfileError::Isolation,
    );
}

#[test]
fn rejects_launch_override_extra_environment_and_duplicate_keys() {
    for (path, replacement) in [
        ("/Config/Entrypoint", json!(["/bin/sh", "-c"])),
        ("/Config/Entrypoint", Value::Null),
        ("/Config/Cmd", json!(["/bin/sh", "-c", "sleep infinity"])),
        (
            "/Config/Cmd",
            json!(["-c", "/bin/sh", "php-fpm -D && exec nginx"]),
        ),
        ("/Config/Cmd", Value::Null),
        (
            "/Config/Env",
            json!([
                "HOME=/var/www/html",
                "PATH=/usr/local/bin:/usr/bin:/bin",
                "LD_PRELOAD=/var/www/html/evil.so"
            ]),
        ),
        (
            "/Config/Env",
            json!([
                "HOME=/var/www/html",
                "PATH=/usr/local/bin:/usr/bin:/bin",
                "HOME=/var/www/html"
            ]),
        ),
        (
            "/Config/Env",
            json!(["HOME=/tmp", "PATH=/usr/local/bin:/usr/bin:/bin"]),
        ),
        (
            "/Config/Env",
            json!(["HOME=/var/www/html", "PATH=/usr/local/bin:/usr/bin:/bin\n"]),
        ),
        ("/Config/Env", Value::Null),
    ] {
        rejects(path, replacement, PhpProfileError::Command);
    }
    let mut reordered = fixture();
    reordered["Config"]["Env"].as_array_mut().unwrap().reverse();
    assert!(verify_php_configuration(&decode(reordered), project(), owner(), &policy()).is_ok());
}

#[test]
fn invalid_trusted_launch_policy_is_rejected_before_container_adoption() {
    let value = decode(fixture());
    for environment in [
        &["HOME=/var/www/html", "HOME=/tmp"][..],
        &["missing_separator"][..],
        &["HOME=/var/www/html\n"][..],
        &["=value"][..],
    ] {
        let mut bad = policy();
        bad.expected_environment = environment;
        assert_eq!(
            verify_php_configuration(&value, project(), owner(), &bad).err(),
            Some(PhpProfileError::Policy)
        );
    }
    let mut bad = policy();
    bad.expected_image_command = &["/bin/sh\0"];
    assert_eq!(
        verify_php_configuration(&value, project(), owner(), &bad).err(),
        Some(PhpProfileError::Policy)
    );
    let oversized = ["arg"; 33];
    bad.expected_image_command = &oversized;
    assert_eq!(
        verify_php_configuration(&value, project(), owner(), &bad).err(),
        Some(PhpProfileError::Policy)
    );
}
