#![allow(dead_code)]
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;
use zawertun_resource_policy::reservations::Kind;
use zawertun_runtime_inspector::{
    companion_profile::{CompanionPolicy, ExpectedNetwork},
    php_profile::LsmExpectation,
};
pub const PROJECT: &str = "00000000-0000-0000-0000-000000000001";
pub const OWNER: &str = "00000000-0000-0000-0000-000000000002";
pub const NETWORK: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
pub const NETWORK2: &str = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";
pub const IMAGE: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
pub const ROOT: &str = "/opt/zawertun-host/data/projects";
pub const SECRETS: &str = "/opt/zawertun-host/data/net2ftp-secrets";
pub const NATIVE: &[ExpectedNetwork<'static>] = &[ExpectedNetwork {
    name: "zawertun-sftp",
    id: NETWORK,
}];
pub const PRIVATE: &[ExpectedNetwork<'static>] = &[ExpectedNetwork {
    name: "zh-n2f-00000000-0000-0000-0000-000000000001",
    id: NETWORK,
}];
pub const GATEWAY: &[ExpectedNetwork<'static>] = &[
    ExpectedNetwork {
        name: "zh-n2f-00000000-0000-0000-0000-000000000001",
        id: NETWORK,
    },
    ExpectedNetwork {
        name: "zh-n2f-in-00000000-0000-0000-0000-000000000001",
        id: NETWORK2,
    },
];
pub fn project() -> Uuid {
    Uuid::parse_str(PROJECT).unwrap()
}
pub fn owner() -> Uuid {
    Uuid::parse_str(OWNER).unwrap()
}
pub fn policy(kind: Kind) -> CompanionPolicy<'static> {
    CompanionPolicy {
        projects_root: Path::new(ROOT),
        secrets_root: Path::new(SECRETS),
        image_id: IMAGE,
        lsm: LsmExpectation::AppArmor("docker-default"),
        networks: match kind {
            Kind::Sftp => NATIVE,
            Kind::Net2FtpGateway => GATEWAY,
            _ => PRIVATE,
        },
        key_volume_mountpoint: match kind {
            Kind::Sftp => Some(Path::new(
                "/var/lib/docker/volumes/zh-sshkeys-00000000-0000-0000-0000-000000000001/_data",
            )),
            Kind::Net2FtpSftp => Some(Path::new(
                "/var/lib/docker/volumes/zh-n2f-keys-00000000-0000-0000-0000-000000000001/_data",
            )),
            _ => None,
        },
        native_sftp_port: if kind == Kind::Sftp {
            Some(22022)
        } else {
            None
        },
        expected_image_entrypoint: match kind {
            Kind::Sftp => &[],
            Kind::Net2FtpApp => &["/usr/local/bin/net2ftp-entrypoint"],
            Kind::Net2FtpSftp => &["/start.sh"],
            Kind::Net2FtpGateway => &["/entrypoint.sh"],
            _ => unreachable!(),
        },
        expected_image_command: if kind == Kind::Sftp {
            &["/start.sh"]
        } else {
            &[]
        },
        expected_environment: match kind {
            Kind::Sftp => &["PATH=/usr/bin:/bin", "PUBLIC_KEY=ssh-ed25519 AAAA"],
            Kind::Net2FtpApp => &[
                "PATH=/usr/bin:/bin",
                "PROJECT_PATH=/_net2ftp/00000000-0000-0000-0000-000000000001",
            ],
            Kind::Net2FtpGateway => &[
                "PATH=/usr/bin:/bin",
                "PROJECT_ID=00000000-0000-0000-0000-000000000001",
            ],
            _ => &["PATH=/usr/bin:/bin"],
        },
    }
}
pub fn fixture(kind: Kind) -> Value {
    let p = policy(kind);
    let (prefix, role, user, memory, cpu, pids) = match kind {
        Kind::Sftp => ("zh-sftp-", None, "", 32 * 1024 * 1024, 100_000_000, 24),
        Kind::Net2FtpSftp => (
            "zh-n2f-sftp-",
            Some("sftp"),
            "root",
            32 * 1024 * 1024,
            100_000_000,
            24,
        ),
        Kind::Net2FtpApp => (
            "zh-n2f-",
            Some("app"),
            "www-data",
            128 * 1024 * 1024,
            250_000_000,
            48,
        ),
        Kind::Net2FtpGateway => (
            "zh-n2f-gateway-",
            Some("gateway"),
            "nginx",
            16 * 1024 * 1024,
            100_000_000,
            24,
        ),
        Kind::Project => unreachable!(),
    };
    let mut labels = json!({"zawertun.project":PROJECT});
    if let Some(role) = role {
        labels["zawertun.net2ftp"] = json!(role);
    }
    let mut binds = vec![];
    let mut mounts = vec![];
    if let Some(keys) = p.key_volume_mountpoint {
        let volume = format!(
            "zh-{}-{PROJECT}",
            if kind == Kind::Sftp {
                "sshkeys"
            } else {
                "n2f-keys"
            }
        );
        binds.push(format!("{ROOT}/{PROJECT}:/srv/files:rw"));
        binds.push(format!("{volume}:/keys"));
        mounts.push(json!({"Type":"bind","Source":format!("{ROOT}/{PROJECT}"),"Destination":"/srv/files","Mode":"rw","RW":true,"Propagation":"rprivate"}));
        mounts.push(json!({"Type":"volume","Source":keys.to_str().unwrap(),"Name":volume,"Destination":"/keys","Mode":"","RW":true,"Driver":"local","Propagation":""}));
    }
    if matches!(kind, Kind::Net2FtpApp | Kind::Net2FtpSftp) {
        let secret = format!("{SECRETS}/{PROJECT}/sftp-password");
        binds.push(format!("{secret}:/run/secrets/sftp-password:ro"));
        mounts.push(json!({"Type":"bind","Source":secret,"Destination":"/run/secrets/sftp-password","Mode":"ro","RW":false,"Propagation":"rprivate"}));
    }
    let tmpfs = match kind {
        Kind::Sftp => json!({"/tmp":"rw,nosuid,nodev,noexec,size=8m"}),
        Kind::Net2FtpSftp => {
            json!({"/tmp":"rw,nosuid,nodev,noexec,size=8m","/run/sshd":"rw,nosuid,nodev,noexec,size=1m","/run/auth":"rw,nosuid,nodev,noexec,size=1m,mode=700"})
        }
        Kind::Net2FtpApp => {
            json!({"/tmp":"rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82","/var/www/html/temp":"rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82","/var/www/html/logs":"rw,nosuid,nodev,noexec,size=4m,uid=82,gid=82"})
        }
        Kind::Net2FtpGateway => json!({"/tmp":"rw,nosuid,nodev,noexec,size=8m,uid=101,gid=101"}),
        Kind::Project => unreachable!(),
    };
    let mut networks = json!({});
    for network in p.networks {
        networks[network.name] = json!({"NetworkID":network.id});
    }
    let caps = if matches!(kind, Kind::Sftp | Kind::Net2FtpSftp) {
        json!(["CHOWN", "DAC_OVERRIDE", "SETUID", "SETGID", "SYS_CHROOT"])
    } else {
        json!([])
    };
    let ports = if kind == Kind::Sftp {
        json!({"2222/tcp":[{"HostIp":"127.0.0.1","HostPort":"22022"}]})
    } else {
        json!({"8080/tcp":null})
    };
    json!({
        "Id":"d".repeat(64),"Name":format!("/{prefix}{PROJECT}"),"Image":IMAGE,"AppArmorProfile":"docker-default",
        "Config":{"Labels":labels,"User":user,"Entrypoint":p.expected_image_entrypoint,"Cmd":p.expected_image_command,"Env":p.expected_environment,"Volumes":{}},
        "State":{"Running":true,"Status":"running","Paused":false,"Restarting":false,"Dead":false},
        "HostConfig":{"Memory":memory,"MemorySwap":memory,"NanoCpus":cpu,"PidsLimit":pids,
          "ReadonlyRootfs":true,"Privileged":false,"CapDrop":["ALL"],"CapAdd":caps,"SecurityOpt":["no-new-privileges:true"],
          "CgroupnsMode":"private","IpcMode":"private","PidMode":"","UTSMode":"","UsernsMode":"","Runtime":"runc",
          "Devices":[],"DeviceRequests":[],"DeviceCgroupRules":[],"GroupAdd":[],"Sysctls":{},
          "MaskedPaths":["/proc/acpi","/proc/asound","/proc/interrupts","/proc/kcore","/proc/keys","/proc/latency_stats","/proc/sched_debug","/proc/scsi","/proc/timer_list","/proc/timer_stats","/sys/devices/virtual/powercap","/sys/firmware"],
          "ReadonlyPaths":["/proc/bus","/proc/fs","/proc/irq","/proc/sys","/proc/sysrq-trigger"],
          "Binds":binds,"Mounts":[],"VolumesFrom":[],"VolumeDriver":"","ContainerIDFile":"","Tmpfs":tmpfs,
          "RestartPolicy":{"Name":"no","MaximumRetryCount":0},"AutoRemove":false,
          "NetworkMode":match kind{Kind::Sftp=>"zawertun-sftp".to_owned(),Kind::Net2FtpGateway=>format!("zh-n2f-in-{PROJECT}"),_=>"none".to_owned()},
          "PublishAllPorts":false,"PortBindings":if kind==Kind::Sftp{ports.clone()}else{json!({})},"Links":[],"ExtraHosts":[],
          "LogConfig":{"Type":"json-file","Config":{"max-size":"5m","max-file":"2"}}
        },"Mounts":mounts,"NetworkSettings":{"Networks":networks,"Ports":ports}
    })
}
