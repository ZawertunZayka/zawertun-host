use bollard::models::NetworkInspect;
use serde_json::{json, Value};
use uuid::Uuid;
use zawertun_runtime_inspector::network_profile::{
    verify_network_profile, NetworkProfileError, VerifiedNetworkProfile,
};

fn project() -> Uuid {
    Uuid::from_u128(1)
}
fn network() -> String {
    "a".repeat(64)
}
fn container() -> String {
    "b".repeat(64)
}
fn caddy() -> String {
    "c".repeat(64)
}
fn database() -> String {
    "d".repeat(64)
}
fn fixture() -> Value {
    json!({
        "Id":network(),"Name":format!("zh-net-{}",project()),
        "Labels":{"zawertun.project":project().to_string()},
        "Internal":true,"Driver":"bridge","Scope":"local",
        "Attachable":false,"Ingress":false,"ConfigOnly":false,
        "Options":{"com.docker.network.bridge.name":format!("zh{}",&project().simple().to_string()[..10])},
        "Containers":{
            (container()):{"Name":format!("zh-p-{}",project())},
            (caddy()):{"Name":"zh-caddy"},
            (database()):{"Name":"zh-mariadb"}
        }
    })
}
fn verify(value: Value) -> Result<VerifiedNetworkProfile, NetworkProfileError> {
    verify_network_profile(
        &serde_json::from_value(value).unwrap(),
        project(),
        &network(),
        &container(),
        true,
        &[&caddy(), &database()],
    )
}

#[test]
fn verifies_exact_pinned_project_and_infrastructure_topology() {
    let verified = verify(fixture()).unwrap();
    assert_eq!(verified.project, project());
    assert_eq!(verified.network_id, network());
    assert_eq!(verified.endpoint_count, 3);
}

#[test]
fn rejects_unknown_or_mismatched_network_identity() {
    for (path, replacement) in [
        ("/Id", json!("e".repeat(64))),
        ("/Id", json!("a".repeat(12))),
        ("/Id", Value::Null),
        ("/Name", json!("bridge")),
        ("/Name", json!(format!("zh-net-{}-extra", project()))),
        ("/Labels/zawertun.project", json!(Uuid::from_u128(2))),
        ("/Labels", Value::Null),
    ] {
        let mut value = fixture();
        *value.pointer_mut(path).unwrap() = replacement;
        assert!(
            matches!(verify(value), Err(NetworkProfileError::Identity)),
            "{path}"
        );
    }
}

#[test]
fn rejects_nonprivate_driver_scope_or_undefined_security_flags() {
    for (path, replacement) in [
        ("/Internal", json!(false)),
        ("/Internal", Value::Null),
        ("/Driver", json!("host")),
        ("/Driver", json!("overlay")),
        ("/Driver", Value::Null),
        ("/Scope", json!("swarm")),
        ("/Scope", Value::Null),
        ("/Attachable", json!(true)),
        ("/Attachable", Value::Null),
        ("/Ingress", json!(true)),
        ("/Ingress", Value::Null),
        ("/ConfigOnly", json!(true)),
        ("/ConfigOnly", Value::Null),
        ("/ConfigFrom", json!({"Network":"foreign"})),
        ("/Peers", json!([{"Name":"peer","IP":"192.0.2.1"}])),
        ("/Services", json!({"foreign":{}})),
    ] {
        let mut value = fixture();
        value[path.trim_start_matches('/')] = replacement;
        assert!(
            matches!(verify(value), Err(NetworkProfileError::Isolation)),
            "{path}"
        );
    }
}

#[test]
fn rejects_unsafe_or_unrecognized_bridge_options() {
    for options in [
        Value::Null,
        json!({}),
        json!({"com.docker.network.bridge.name":"docker0"}),
        json!({"com.docker.network.bridge.name":format!("zh{}",&project().simple().to_string()[..10]),
            "com.docker.network.bridge.gateway_mode_ipv4":"nat-unprotected"}),
        json!({"com.docker.network.bridge.name":format!("zh{}",&project().simple().to_string()[..10]),
            "com.docker.network.bridge.trusted_host_interfaces":"eth0"}),
    ] {
        let mut value = fixture();
        value["Options"] = options;
        assert!(matches!(verify(value), Err(NetworkProfileError::Options)));
    }
}

#[test]
fn rejects_foreign_missing_aliased_and_malformed_endpoint_membership() {
    let mut missing = fixture();
    missing["Containers"]
        .as_object_mut()
        .unwrap()
        .remove(&container());
    assert!(matches!(
        verify(missing),
        Err(NetworkProfileError::Membership)
    ));
    let mut foreign = fixture();
    foreign["Containers"]["e".repeat(64)] = json!({"Name":"foreign"});
    assert!(matches!(
        verify(foreign),
        Err(NetworkProfileError::Membership)
    ));
    let mut replaced = fixture();
    replaced["Containers"]
        .as_object_mut()
        .unwrap()
        .remove(&database());
    replaced["Containers"]["e".repeat(64)] = json!({"Name":"zh-mariadb"});
    assert!(matches!(
        verify(replaced),
        Err(NetworkProfileError::Membership)
    ));
    for name in [
        Value::Null,
        json!(""),
        json!("zh-p-foreign"),
        json!("zh-p-\nforged"),
    ] {
        let mut value = fixture();
        value["Containers"][container()]["Name"] = name;
        assert!(matches!(
            verify(value),
            Err(NetworkProfileError::Membership)
        ));
    }
    let mut missing = fixture();
    missing["Containers"] = Value::Null;
    assert!(matches!(
        verify(missing),
        Err(NetworkProfileError::Membership)
    ));
    let mut short = fixture();
    let endpoint = short["Containers"]
        .as_object_mut()
        .unwrap()
        .remove(&container())
        .unwrap();
    short["Containers"]["b".repeat(12)] = endpoint;
    assert!(matches!(
        verify(short),
        Err(NetworkProfileError::Membership)
    ));
    let mut excessive = fixture();
    for index in 0..17 {
        excessive["Containers"][format!("{index:064x}")] = json!({"Name":"unexpected"});
    }
    assert!(matches!(
        verify(excessive),
        Err(NetworkProfileError::Membership)
    ));
    for name in [
        Value::Null,
        json!(""),
        json!("infra\nforged"),
        json!("x".repeat(256)),
    ] {
        let mut value = fixture();
        value["Containers"][caddy()]["Name"] = name;
        assert!(matches!(
            verify(value),
            Err(NetworkProfileError::Membership)
        ));
    }
}

#[test]
fn rejects_untrusted_policy_ids_duplicates_and_excessive_membership() {
    let value: NetworkInspect = serde_json::from_value(fixture()).unwrap();
    for (project, network, container, infra) in [
        (
            Uuid::nil(),
            network(),
            container(),
            vec![caddy(), database()],
        ),
        (
            project(),
            "a".repeat(12),
            container(),
            vec![caddy(), database()],
        ),
        (
            project(),
            network(),
            "B".repeat(64),
            vec![caddy(), database()],
        ),
        (project(), network(), container(), vec![caddy(), caddy()]),
        (project(), network(), container(), vec![container()]),
        (project(), network(), container(), vec!["g".repeat(64)]),
        (project(), network(), container(), vec![caddy(); 16]),
    ] {
        let ids: Vec<&str> = infra.iter().map(String::as_str).collect();
        assert!(matches!(
            verify_network_profile(&value, project, &network, &container, true, &ids),
            Err(NetworkProfileError::InvalidPolicy)
        ));
    }
}

#[test]
fn sleeping_project_requires_exact_independently_expected_absent_endpoint() {
    let mut dormant = fixture();
    dormant["Containers"]
        .as_object_mut()
        .unwrap()
        .remove(&container());
    let dormant: NetworkInspect = serde_json::from_value(dormant).unwrap();
    let live: NetworkInspect = serde_json::from_value(fixture()).unwrap();
    let check = |value: &NetworkInspect, attached| {
        verify_network_profile(
            value,
            project(),
            &network(),
            &container(),
            attached,
            &[&caddy(), &database()],
        )
    };
    assert_eq!(check(&dormant, false).unwrap().endpoint_count, 2);
    assert!(matches!(
        check(&dormant, true),
        Err(NetworkProfileError::Membership)
    ));
    assert!(matches!(
        check(&live, false),
        Err(NetworkProfileError::Membership)
    ));
    assert!(matches!(
        verify_network_profile(
            &dormant,
            project(),
            &network(),
            &container(),
            false,
            &[&container()]
        ),
        Err(NetworkProfileError::InvalidPolicy)
    ));
    assert!(matches!(
        verify_network_profile(
            &dormant,
            project(),
            &network(),
            "short",
            false,
            &[&caddy(), &database()]
        ),
        Err(NetworkProfileError::InvalidPolicy)
    ));
}
