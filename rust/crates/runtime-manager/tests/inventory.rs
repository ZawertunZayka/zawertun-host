use bollard::models::ContainerInspectResponse;
use serde_json::{json, Value};
use uuid::Uuid;
use zawertun_runtime_inspector::inventory::{
    verify_resource_profile, ProfileError, ResourceCeilings, VerifiedResourceProfile,
};

const MIB: u64 = 1024 * 1024;
fn project() -> Uuid {
    Uuid::from_u128(1)
}
fn owner() -> Uuid {
    Uuid::from_u128(2)
}
fn ceilings() -> ResourceCeilings {
    ResourceCeilings {
        memory_bytes: 256 * MIB,
        nano_cpus: 500_000_000,
        pids: 80,
    }
}
fn fixture() -> Value {
    json!({
        "Id":"abcdef0123456789".repeat(4),"Name":format!("/zh-p-{}",project()),
        "Config":{"Labels":{"zawertun.project":project().to_string(),"zawertun.owner":owner().to_string()}},
        "HostConfig":{"Memory":128*MIB,"MemorySwap":128*MIB,"NanoCpus":250_000_001,"PidsLimit":72},
        "State":{"Running":true,"Status":"running","Paused":false,"Restarting":false,"Dead":false}
    })
}
fn verify(value: Value) -> Result<VerifiedResourceProfile, ProfileError> {
    let value: ContainerInspectResponse = serde_json::from_value(value).unwrap();
    verify_resource_profile(&value, project(), owner(), ceilings())
}

#[test]
fn uses_actual_limits_and_rounds_fractional_milli_cpu_up() {
    let profile = verify(fixture()).unwrap();
    assert_eq!(profile.container_id, "abcdef0123456789".repeat(4));
    assert_eq!(profile.project.project, project());
    assert_eq!(profile.project.owner, owner());
    assert_eq!(profile.project.request.memory_bytes, 128 * MIB);
    assert_eq!(profile.project.request.cpu_millis, 251);
    assert_eq!(profile.pids_limit, 72); // Trusted ceiling, not a hardcoded 64.
    assert!(profile.project.running);
    for (nano, expected) in [(1, 1), (250_000_000, 250), (i64::MAX, 9_223_372_036_855)] {
        let mut value = fixture();
        value["HostConfig"]["NanoCpus"] = json!(nano);
        let value: ContainerInspectResponse = serde_json::from_value(value).unwrap();
        let limits = ResourceCeilings {
            nano_cpus: i64::MAX as u64,
            ..ceilings()
        };
        assert_eq!(
            verify_resource_profile(&value, project(), owner(), limits)
                .unwrap()
                .project
                .request
                .cpu_millis,
            expected
        );
    }
}

#[test]
fn rejects_aliases_malformed_ids_and_ownership_drift() {
    for (path, replacement) in [
        ("/Id", json!("a".repeat(12))),
        ("/Id", json!("A".repeat(64))),
        ("/Id", json!("g".repeat(64))),
        ("/Id", Value::Null),
        ("/Name", json!(format!("zh-p-{}", project()))),
        ("/Name", json!(format!("/zh-p-{}-extra", project()))),
        ("/Config/Labels/zawertun.owner", json!(project())),
        ("/Config/Labels/zawertun.project", json!(owner())),
        ("/Config/Labels", Value::Null),
    ] {
        let mut value = fixture();
        *value.pointer_mut(path).unwrap() = replacement;
        assert!(
            matches!(verify(value), Err(ProfileError::Identity)),
            "{path}"
        );
    }
}

#[test]
fn rejects_missing_unlimited_negative_and_over_policy_resources() {
    for (field, invalid) in [
        ("Memory", json!(0)),
        ("Memory", json!(-1)),
        ("Memory", json!(512 * MIB)),
        ("MemorySwap", json!(-1)),
        ("MemorySwap", json!(256 * MIB)),
        ("NanoCpus", json!(0)),
        ("NanoCpus", json!(-1)),
        ("NanoCpus", json!(500_000_001)),
        ("PidsLimit", json!(0)),
        ("PidsLimit", json!(-1)),
        ("PidsLimit", json!(81)),
    ] {
        let mut value = fixture();
        value["HostConfig"][field] = invalid;
        assert!(
            matches!(verify(value), Err(ProfileError::Resources)),
            "{field}"
        );
    }
    for field in ["Memory", "MemorySwap", "NanoCpus", "PidsLimit"] {
        let mut value = fixture();
        value["HostConfig"].as_object_mut().unwrap().remove(field);
        assert!(
            matches!(verify(value), Err(ProfileError::Resources)),
            "{field}"
        );
    }
    let mut value = fixture();
    value["HostConfig"] = Value::Null;
    assert!(matches!(verify(value), Err(ProfileError::Resources)));
}

#[test]
fn accepts_only_definite_running_created_or_exited_states() {
    for status in ["created", "exited"] {
        let mut value = fixture();
        value["State"]["Status"] = json!(status);
        value["State"]["Running"] = json!(false);
        assert!(!verify(value).unwrap().project.running);
    }
    for (field, replacement) in [
        ("Status", json!("restarting")),
        ("Status", json!("paused")),
        ("Status", json!("removing")),
        ("Status", json!("dead")),
        ("Status", json!("created")),
        ("Status", Value::Null),
        ("Running", json!(false)),
        ("Running", Value::Null),
        ("Paused", json!(true)),
        ("Paused", Value::Null),
        ("Restarting", json!(true)),
        ("Restarting", Value::Null),
        ("Dead", json!(true)),
        ("Dead", Value::Null),
    ] {
        let mut value = fixture();
        value["State"][field] = replacement;
        assert!(matches!(verify(value), Err(ProfileError::State)), "{field}");
    }
}

#[test]
fn policy_ceiling_must_be_explicit_and_positive() {
    let value: ContainerInspectResponse = serde_json::from_value(fixture()).unwrap();
    for limits in [
        ResourceCeilings {
            memory_bytes: 0,
            ..ceilings()
        },
        ResourceCeilings {
            nano_cpus: 0,
            ..ceilings()
        },
        ResourceCeilings {
            pids: 0,
            ..ceilings()
        },
    ] {
        assert!(matches!(
            verify_resource_profile(&value, project(), owner(), limits),
            Err(ProfileError::InvalidPolicy)
        ));
    }
}

#[test]
fn rejects_nil_trusted_identity() {
    let value: ContainerInspectResponse = serde_json::from_value(fixture()).unwrap();
    for (project, owner) in [(Uuid::nil(), owner()), (project(), Uuid::nil())] {
        assert!(matches!(
            verify_resource_profile(&value, project, owner, ceilings()),
            Err(ProfileError::Identity)
        ));
    }
}
