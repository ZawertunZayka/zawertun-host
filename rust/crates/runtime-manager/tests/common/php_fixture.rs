#![allow(dead_code)]
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;
use zawertun_runtime_inspector::{
    inventory::ResourceCeilings,
    php_profile::{LsmExpectation, PhpPolicy},
};
pub const ROOT: &str = "/opt/zawertun-host/data/projects";
pub const IMAGE: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
pub const NETWORK: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
pub const PROCESS_LABEL: &str = "system_u:system_r:container_t:s0:c123,c456";
pub const MOUNT_LABEL: &str = "system_u:object_r:container_file_t:s0:c123,c456";
pub fn project() -> Uuid {
    Uuid::from_u128(1)
}
pub fn owner() -> Uuid {
    Uuid::from_u128(2)
}
pub fn policy() -> PhpPolicy<'static> {
    PhpPolicy {
        resources: ResourceCeilings {
            memory_bytes: 128 * 1024 * 1024,
            nano_cpus: 250_000_000,
            pids: 64,
        },
        projects_root: Path::new(ROOT),
        image_id: IMAGE,
        network_id: NETWORK,
        lsm: LsmExpectation::AppArmor("docker-default"),
        expected_image_entrypoint: &["docker-php-entrypoint"],
        expected_image_command: &["/bin/sh", "-c", "php-fpm -D && exec nginx"],
        expected_environment: &["HOME=/var/www/html", "PATH=/usr/local/bin:/usr/bin:/bin"],
    }
}
pub fn fixture() -> Value {
    json!({
        "Id":"c".repeat(64),"Name":format!("/zh-p-{}",project()),"Image":IMAGE,
        "AppArmorProfile":"docker-default","ProcessLabel":PROCESS_LABEL,"MountLabel":MOUNT_LABEL,
        "Config":{"Entrypoint":["docker-php-entrypoint"],"Cmd":["/bin/sh","-c","php-fpm -D && exec nginx"],
            "Env":["HOME=/var/www/html","PATH=/usr/local/bin:/usr/bin:/bin"],"User":"1000:1000","WorkingDir":"/var/www/html","Volumes":{},
            "Labels":{"zawertun.project":project().to_string(),"zawertun.owner":owner().to_string()}},
        "State":{"Running":true,"Status":"running","Paused":false,"Restarting":false,"Dead":false},
        "HostConfig":{
            "Memory":134217728,"MemorySwap":134217728,"NanoCpus":250000000,"PidsLimit":64,
            "ReadonlyRootfs":true,"Privileged":false,"OomKillDisable":false,
            "CapDrop":["ALL"],"CapAdd":[],"SecurityOpt":["no-new-privileges:true"],
            "MaskedPaths":["/proc/acpi","/proc/asound","/proc/interrupts","/proc/kcore","/proc/keys","/proc/latency_stats","/proc/sched_debug","/proc/scsi","/proc/timer_list","/proc/timer_stats","/sys/devices/virtual/powercap","/sys/firmware"],
            "ReadonlyPaths":["/proc/bus","/proc/fs","/proc/irq","/proc/sys","/proc/sysrq-trigger"],
            "CgroupnsMode":"private","IpcMode":"private","PidMode":"","UTSMode":"","UsernsMode":"","Runtime":"runc",
            "Devices":[],"DeviceRequests":[],"DeviceCgroupRules":[],"GroupAdd":[],"Sysctls":{},
            "Binds":[format!("{ROOT}/{}:/var/www/html:rw",project())],"Mounts":[],"VolumesFrom":[],
            "VolumeDriver":"","ContainerIDFile":"",
            "Tmpfs":{"/tmp":"rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000"},
            "RestartPolicy":{"Name":"no","MaximumRetryCount":0},"AutoRemove":false,
            "NetworkMode":format!("zh-net-{}",project()),"PublishAllPorts":false,"PortBindings":{},"Links":[],"ExtraHosts":[],
            "LogConfig":{"Type":"json-file","Config":{"max-size":"5m","max-file":"2"}}
        },
        "Mounts":[{"Type":"bind","Source":format!("{ROOT}/{}",project()),"Destination":"/var/www/html","RW":true,"Mode":"rw","Propagation":"rprivate"}],
        "NetworkSettings":{"Networks":{format!("zh-net-{}",project()):{"NetworkID":NETWORK}},"Ports":{"80/tcp":null}}
    })
}
