//! Actual executable composition proof, restricted to the disposable CI lab.
//! Not a deployment mode or public API. A failure is an uncertain lab outcome:
//! its independent fixture must stop/remove its exact owned resources before
//! another writer is admitted. No automatic production handoff is attempted.
use crate::private_socket::PrivateSocket;
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    ConnectOptions,
};
use std::{
    env,
    fs::{File, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    str::FromStr,
    time::Duration,
};
use uuid::Uuid;
use zawertun_resource_policy::{reservations::Ledger, Policy};
use zawertun_runtime_inspector::{
    approved_intent::ApprovedPhpStartGuard,
    budget::LinuxMetrics,
    commands::{CommandConfig, CommandError},
    control::ControlError,
    crash_fence::{CrashFence, RecoveryWitness},
    discovery::{discover, DiscoveryConfig, DockerInventoryReader},
    docker_transport::connect_with_pinned_api,
    native_audit::{unchanged_native_inventory, verify_native_snapshot, NativeAuditConfig},
    php_audit::{
        parse_network_pins, unchanged_php_inventory, verify_approved_php_snapshot, PhpAuditConfig,
        PhpAuditError,
    },
    runtime_api::{self, UnixPeer},
    startup::{PreparedRuntime, StartupConfig},
    supervisor::{SupervisorConfig, SweepReport},
    trusted_fleet::collect_trusted_fleet,
    writer_lock::WriterLock,
};
use zawertun_runtime_store::{
    php::PhpSnapshotStore, sftp::SftpSnapshotStore, Desired, IntentStore, Version,
};
use zawertun_scheduler::Scheduler;

fn private(name: &str) -> Result<String, String> {
    env::var(name).map_err(|_| "missing disposable runtime configuration".to_owned())
}
fn identity(name: &str) -> Result<Uuid, String> {
    let value =
        Uuid::parse_str(&private(name)?).map_err(|_| "invalid disposable runtime identity")?;
    if value.is_nil() {
        return Err("invalid disposable runtime identity".into());
    }
    Ok(value)
}
fn full_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn open_directory(path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .map_err(|_| "disposable runtime directory unavailable".into())
}
fn lab_directory(projects: &Path, project: Uuid) -> Result<File, String> {
    let root = projects.parent().ok_or("invalid disposable runtime root")?;
    if projects.file_name().and_then(|v| v.to_str()) != Some("projects")
        || root.parent() != Some(Path::new("/tmp"))
        || !root
            .file_name()
            .and_then(|v| v.to_str())
            .is_some_and(|v| v.starts_with("zh-php-adoption-") && v.len() <= 80)
        || std::fs::canonicalize(root).map_err(|_| "invalid disposable runtime root")? != root
        || std::fs::canonicalize(projects).map_err(|_| "invalid disposable runtime root")?
            != projects
    {
        return Err("invalid disposable runtime root".into());
    }
    let directory = open_directory(root)?;
    let metadata = directory
        .metadata()
        .map_err(|_| "invalid disposable runtime root")?;
    if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o777 != 0o700 {
        return Err("invalid disposable runtime root".into());
    }
    let marker = root.join(".zawertun-disposable-lab");
    let info =
        std::fs::symlink_metadata(&marker).map_err(|_| "missing disposable runtime marker")?;
    if !info.is_file()
        || info.uid() != metadata.uid()
        || info.nlink() != 1
        || info.len() > 64
        || info.mode() & 0o022 != 0
        || std::fs::read_to_string(marker)
            .map_err(|_| "invalid disposable runtime marker")?
            .trim()
            != project.to_string()
    {
        return Err("invalid disposable runtime marker".into());
    }
    Ok(directory)
}

/// A bounded HTTP client for the lab's actual private Unix listener. Raw response
/// contents are never returned in an error or logged. A timeout is not retried.
struct ControlResponse {
    status: u16,
    body: serde_json::Value,
}
async fn control_request(
    socket: PathBuf,
    method: &'static str,
    path: String,
    body: Option<serde_json::Value>,
) -> Result<ControlResponse, String> {
    tokio::task::spawn_blocking(move || {
        use std::{io::{Read, Write}, os::unix::net::UnixStream};
        let mut stream = UnixStream::connect(socket).map_err(|_| "disposable control socket unavailable")?;
        stream.set_read_timeout(Some(Duration::from_secs(20))).map_err(|_| "disposable control timeout configuration failed")?;
        stream.set_write_timeout(Some(Duration::from_secs(3))).map_err(|_| "disposable control timeout configuration failed")?;
        let body = body.map(|body| body.to_string()).unwrap_or_default();
        let request = format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        stream.write_all(request.as_bytes()).map_err(|_| "disposable control write failed")?;
        let mut response = Vec::new();
        stream.take(8193).read_to_end(&mut response).map_err(|_| "disposable control outcome unconfirmed")?;
        if response.len() > 8192 { return Err("disposable control response limit exceeded".to_owned()); }
        let response = std::str::from_utf8(&response).map_err(|_| "invalid disposable control response")?;
        let (headers, body) = response.split_once("\r\n\r\n").ok_or("invalid disposable control response")?;
        let mut status = headers.lines().next().ok_or("invalid disposable control response")?.split_whitespace();
        if status.next() != Some("HTTP/1.1") { return Err("invalid disposable control response".to_owned()); }
        let status = status.next().and_then(|code| code.parse::<u16>().ok()).filter(|code| (100..=599).contains(code)).ok_or("invalid disposable control response")?;
        let body = if status == 204 && body.is_empty() { serde_json::Value::Null } else { serde_json::from_str(body).map_err(|_| "invalid disposable control JSON")? };
        Ok(ControlResponse { status, body })
    }).await.map_err(|_| "disposable control client failed".to_owned())?
}
async fn stop_over_socket(
    socket: PathBuf,
    project: Uuid,
    owner: Uuid,
    version: Version,
) -> Result<(), String> {
    let body = serde_json::json!({"actor":owner,"epoch":version.epoch,"revision":version.revision});
    let response = control_request(
        socket,
        "POST",
        format!("/v1/projects/{project}/owners/{owner}/stop"),
        Some(body),
    )
    .await?;
    let expected = serde_json::json!({"epoch":version.epoch,"revision":version.revision.checked_add(1).ok_or("disposable command revision exhausted")?,"desired":"manual_stopped","application":"draining"});
    if response.status != 200 || response.body != expected {
        return Err("disposable control stop not confirmed".to_owned());
    }
    Ok(())
}

// These empty, exclusive markers only coordinate the two hosted fixture
// processes. Neither grants a lease or substitutes for a Docker observation.
fn signal_terminal(path: &Path) -> Result<(), String> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map(|_| ())
        .map_err(|_| "disposable terminal signal failed".into())
}
async fn wait_for_signal(path: &Path, seconds: usize) -> Result<(), String> {
    for _ in 0..seconds * 10 {
        match std::fs::symlink_metadata(path) {
            Ok(m)
                if m.is_file()
                    && m.nlink() == 1
                    && m.len() == 0
                    && m.mode() & 0o777 == 0o600
                    && m.uid() == unsafe { libc::geteuid() } =>
            {
                return Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                tokio::time::sleep(Duration::from_millis(100)).await
            }
            _ => return Err("invalid terminal lab signal".into()),
        }
    }
    Err("disposable terminal startup timed out".into())
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Exercise,
    AuditStopped,
    AuditRunning,
    AuditPendingStop,
}
pub async fn run(socket: &str, mode: Mode) -> Result<(), String> {
    // Environmental opt-in alone is insufficient; every resource and database
    // below must also match the isolated lab identity and private filesystem.
    for (name, value) in [
        ("GITHUB_ACTIONS", "true"),
        ("CI", "true"),
        ("RUNNER_ENVIRONMENT", "github-hosted"),
        ("ZAWERTUN_DISPOSABLE_DOCKER_TESTS", "1"),
    ] {
        if private(name)?.as_str() != value {
            return Err("disposable CI runtime exercise required".into());
        }
    }
    if socket != "/var/run/docker.sock" {
        return Err("disposable local Docker socket required".into());
    }
    let project = identity("ZAWERTUN_TEST_PROJECT")?;
    let owner = identity("ZAWERTUN_TEST_OWNER")?;
    let container_id = private("ZAWERTUN_TEST_CONTAINER_ID")?;
    let network_id = private("ZAWERTUN_TEST_NETWORK_ID")?;
    let image_id = private("ZAWERTUN_TEST_IMAGE_ID")?;
    let sftp_container_id = private("ZAWERTUN_TEST_SFTP_CONTAINER_ID")?;
    let sftp_network_id = private("ZAWERTUN_TEST_SFTP_NETWORK_ID")?;
    let sftp_image_id = private("ZAWERTUN_TEST_SFTP_IMAGE_ID")?;
    let sftp_port = private("ZAWERTUN_TEST_SFTP_PORT")?
        .parse::<u16>()
        .ok()
        .filter(|port| *port >= 1024)
        .ok_or("invalid disposable native SFTP port")?;
    if !full_id(&container_id)
        || !full_id(&network_id)
        || !image_id.strip_prefix("sha256:").is_some_and(full_id)
        || !full_id(&sftp_container_id)
        || !full_id(&sftp_network_id)
        || !sftp_image_id.strip_prefix("sha256:").is_some_and(full_id)
        || container_id == sftp_container_id
        || network_id == sftp_network_id
    {
        return Err("invalid disposable runtime pins".into());
    }
    let projects = PathBuf::from(private("ZAWERTUN_TEST_PROJECTS_ROOT")?);
    let directory = lab_directory(&projects, project)?;
    let secrets = PathBuf::from(private("ZAWERTUN_AUDIT_SECRETS_ROOT")?);
    if secrets
        != projects
            .parent()
            .ok_or("invalid disposable runtime root")?
            .join("secrets")
        || std::fs::canonicalize(&secrets).map_err(|_| "invalid disposable secrets directory")?
            != secrets
    {
        return Err("invalid disposable secrets directory".into());
    }
    let secrets_directory = open_directory(&secrets)?;
    let secret_metadata = secrets_directory
        .metadata()
        .map_err(|_| "invalid disposable secrets directory")?;
    if secret_metadata.uid() != unsafe { libc::geteuid() }
        || secret_metadata.mode() & 0o777 != 0o700
    {
        return Err("invalid disposable secrets directory".into());
    }
    let uri = private("ZAWERTUN_AUDIT_DATABASE_URL")?;
    if uri.len() > 8192 {
        return Err("invalid disposable database configuration".into());
    }
    let options = PgConnectOptions::from_str(&uri)
        .map_err(|_| "invalid disposable database configuration")?
        .disable_statement_logging();
    let pg_socket = projects
        .parent()
        .ok_or("invalid disposable runtime root")?
        .join("pgsocket");
    if options.get_socket() != Some(&pg_socket)
        || options.get_database() != Some("zawertun_runtime_exercise_test")
    {
        return Err("disposable Unix PostgreSQL database required".into());
    }
    if std::fs::canonicalize(&pg_socket).map_err(|_| "invalid disposable database socket")?
        != pg_socket
    {
        return Err("invalid disposable database socket".into());
    }
    // Lock is held before the first DB snapshot or Docker inventory read.
    let writer =
        WriterLock::acquire(&directory).map_err(|_| "disposable writer lease unavailable")?;
    // Persist before any DB snapshot or Docker inventory/mutation. Never clear
    // merely because this process exits: independent fixture cleanup owns drain.
    let (_crash_fence, witness, expected_status, expected_desired, revision) = match mode {
        Mode::Exercise => (
            Some(
                CrashFence::begin(&directory)
                    .map_err(|_| "disposable runtime recovery required")?,
            ),
            None,
            "running",
            Desired::Enabled,
            0,
        ),
        Mode::AuditRunning => (
            None,
            Some(RecoveryWitness::open(&directory).map_err(|_| "intact recovery marker required")?),
            "running",
            Desired::Enabled,
            0,
        ),
        Mode::AuditStopped | Mode::AuditPendingStop => (
            None,
            Some(RecoveryWitness::open(&directory).map_err(|_| "intact recovery marker required")?),
            "stopped",
            Desired::ManualStopped,
            1,
        ),
    };
    let pool = tokio::time::timeout(
        Duration::from_secs(5),
        PgPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(Duration::from_secs(3))
            .connect_with(options),
    )
    .await
    .map_err(|_| "disposable database connection timed out")?
    .map_err(|_| "disposable database unavailable")?;
    let snapshots = PhpSnapshotStore::new(pool.clone());
    let approved_records = snapshots
        .approved_snapshot(1)
        .await
        .map_err(|error| format!("disposable approved PHP snapshot rejected: {error:?}"))?;
    let records: Vec<_> = approved_records
        .iter()
        .map(|record| record.project.clone())
        .collect();
    let native_snapshots = SftpSnapshotStore::new(pool.clone());
    let native_records = native_snapshots
        .snapshot(300)
        .await
        .map_err(|error| format!("disposable native SFTP snapshot rejected: {error:?}"))?;
    if native_records.len() != 1
        || native_records[0].project != project
        || native_records[0].owner != owner
        || native_records[0].container_id != sftp_container_id
        || native_records[0].network_id != sftp_network_id
        || native_records[0].network_name != "zawertun-sftp"
        || native_records[0].image_id != sftp_image_id
        || native_records[0].port != sftp_port
        || !native_records[0].eligible
        || !native_records[0].restore_mode
        || native_records[0].runtime != "php"
        || native_records[0].status != expected_status
    {
        return Err("disposable native SFTP database identity mismatch".into());
    }
    if records.len() != 1
        || records[0].intent.project != project
        || records[0].intent.owner != owner
        || records[0].container_id != container_id
        || !records[0].intent.eligible
        || records[0].intent.desired != expected_desired
        || records[0].intent.version.epoch != project
        || records[0].intent.version.revision != revision
        || records[0].slug != "ci-php-lab"
        || records[0].memory_mib != 128
    {
        return Err("disposable PHP database identity mismatch".into());
    }
    let docker = connect_with_pinned_api(socket, 5)
        .await
        .map_err(|error| format!("disposable Docker transport rejected: {error}"))?;
    let image = docker
        .inspect_image(&image_id)
        .await
        .map_err(|_| "disposable approved image unavailable")?;
    if image.id.as_deref() != Some(&image_id) {
        return Err("disposable approved image mismatch".into());
    }
    let defaults = image
        .config
        .as_ref()
        .ok_or("disposable image defaults missing")?;
    let labels = defaults
        .labels
        .as_ref()
        .ok_or("disposable image labels missing")?;
    if labels.get("zawertun.disposable-test").map(String::as_str) != Some("php-adoption-v1")
        || labels.get("zawertun.project").map(String::as_str) != Some(project.to_string().as_str())
    {
        return Err("disposable approved image identity mismatch".into());
    }
    let native_image = docker
        .inspect_image(&sftp_image_id)
        .await
        .map_err(|_| "disposable approved SFTP image unavailable")?;
    let native_image_labels = native_image
        .config
        .as_ref()
        .and_then(|c| c.labels.as_ref())
        .ok_or("disposable approved SFTP image labels missing")?;
    if native_image.id.as_deref() != Some(&sftp_image_id)
        || native_image_labels
            .get("zawertun.disposable-test")
            .map(String::as_str)
            != Some("php-adoption-v1")
        || native_image_labels
            .get("zawertun.project")
            .map(String::as_str)
            != Some(project.to_string().as_str())
    {
        return Err("disposable approved SFTP image identity mismatch".into());
    }
    let native_audit = NativeAuditConfig {
        image_id: &sftp_image_id,
        apparmor_profile: "docker-default",
        projects_root: &projects,
        secrets_root: &secrets,
    };
    let networks = parse_network_pins(&format!("{project}={network_id},-,-"))
        .map_err(|_| "invalid disposable network pin")?;
    let audit = PhpAuditConfig {
        image_id: &image_id,
        apparmor_profile: "docker-default",
        projects_root: &projects,
        networks: &networks,
    };
    // Both authoritative PostgreSQL sources and independently approved images
    // describe exactly one PHP project and one stopped native SFTP companion.
    let reader = DockerInventoryReader(docker.clone());
    let first = discover(&reader, DiscoveryConfig::default())
        .await
        .map_err(|error| format!("disposable discovery rejected: {error:?}"))?;
    if first.containers().len() != 2 {
        return Err("disposable fleet must contain only PHP and native SFTP".into());
    }
    let network_labels = first
        .networks()
        .get(&network_id)
        .and_then(|n| n.labels.as_ref())
        .ok_or("disposable network labels missing")?;
    if network_labels
        .get("zawertun.disposable-test")
        .map(String::as_str)
        != Some("php-adoption-v1")
        || network_labels.get("zawertun.project").map(String::as_str)
            != Some(project.to_string().as_str())
    {
        return Err("disposable network ownership mismatch".into());
    }
    let expect_running = matches!(mode, Mode::AuditPendingStop | Mode::AuditRunning);
    let raw = first
        .containers()
        .get(&container_id)
        .ok_or("disposable PHP container missing")?;
    let labels = raw
        .inspect
        .config
        .as_ref()
        .and_then(|c| c.labels.as_ref())
        .ok_or("disposable PHP labels missing")?;
    if labels.get("zawertun.disposable-test").map(String::as_str) != Some("php-adoption-v1")
        || raw.inspect.state.as_ref().and_then(|s| s.running) != Some(expect_running)
    {
        return Err("unexpected disposable PHP ownership or state".into());
    }
    let raw_native = first
        .containers()
        .get(&sftp_container_id)
        .ok_or("disposable native SFTP container missing")?;
    if raw_native
        .inspect
        .config
        .as_ref()
        .and_then(|c| c.labels.as_ref())
        .and_then(|l| l.get("zawertun.disposable-test"))
        .map(String::as_str)
        != Some("php-adoption-v1")
        || raw_native.inspect.state.as_ref().and_then(|s| s.running) != Some(false)
    {
        return Err("disposable native SFTP must be owned and initially stopped".into());
    }
    let native_network_labels = first
        .networks()
        .get(&sftp_network_id)
        .and_then(|n| n.labels.as_ref())
        .ok_or("disposable native SFTP network labels missing")?;
    if native_network_labels
        .get("zawertun.disposable-test")
        .map(String::as_str)
        != Some("php-adoption-v1")
        || native_network_labels
            .get("zawertun.disposable-project")
            .map(String::as_str)
            != Some(project.to_string().as_str())
    {
        return Err("disposable native SFTP network ownership mismatch".into());
    }
    let native_volume = first
        .volumes()
        .get(&format!("zh-sshkeys-{project}"))
        .ok_or("disposable native SFTP key volume missing")?;
    if native_volume
        .labels
        .get("zawertun.disposable-test")
        .map(String::as_str)
        != Some("php-adoption-v1")
        || native_volume
            .labels
            .get("zawertun.project")
            .map(String::as_str)
            != Some(project.to_string().as_str())
    {
        return Err("disposable native SFTP key volume ownership mismatch".into());
    }
    if mode == Mode::AuditPendingStop {
        // Only classify a strict account-state refusal after the complete
        // recipe and network checks. Never create a VerifiedFleet, ledger,
        // controller or command handle for this divergent inventory.
        let second = discover(&reader, DiscoveryConfig::default())
            .await
            .map_err(|_| "pending stop rediscovery failed")?;
        for observed in [&first, &second] {
            if observed.containers().len() != 2
                || observed.networks().len() != 2
                || observed.volumes().len() != 1
                || verify_approved_php_snapshot(observed, &approved_records, &image, &audit)
                    != Err(PhpAuditError::AccountState)
            {
                return Err("unconfirmed pending manual stop".into());
            }
            verify_native_snapshot(observed, &native_records, &native_image, &native_audit)
                .map_err(|_| "pending stop companion refused")?;
        }
        unchanged_php_inventory(&first, &second, &records, &audit)
            .map_err(|_| "pending stop inventory changed")?;
        unchanged_native_inventory(&first, &second, &native_records)
            .map_err(|_| "pending stop companion changed")?;
        snapshots
            .revalidate_approved(&approved_records, 1)
            .await
            .map_err(|_| "pending stop database changed")?;
        native_snapshots
            .revalidate(&native_records, 300)
            .await
            .map_err(|_| "pending stop companion database changed")?;
        witness
            .ok_or("missing recovery marker")?
            .revalidate()
            .map_err(|_| "recovery marker changed")?;
        return Ok(());
    }
    verify_approved_php_snapshot(&first, &approved_records, &image, &audit)
        .map_err(|error| format!("disposable approved PHP audit rejected: {error:?}"))?;
    let first_fleet = collect_trusted_fleet(
        &first,
        &records,
        &image,
        &audit,
        &native_records,
        Some((&native_image, &native_audit)),
    )
    .map_err(|error| format!("disposable fleet rejected: {error:?}"))?;
    if first_fleet.projects().len() != 1
        || first_fleet.projects()[0].project.running != expect_running
        || first_fleet.companions().len() != 1
        || first_fleet.companions()[0].running
    {
        return Err("unexpected initial disposable fleet state".into());
    }
    let second = discover(&reader, DiscoveryConfig::default())
        .await
        .map_err(|error| format!("disposable rediscovery rejected: {error:?}"))?;
    verify_approved_php_snapshot(&second, &approved_records, &image, &audit)
        .map_err(|error| format!("disposable approved PHP re-audit rejected: {error:?}"))?;
    let fleet = collect_trusted_fleet(
        &second,
        &records,
        &image,
        &audit,
        &native_records,
        Some((&native_image, &native_audit)),
    )
    .map_err(|error| format!("disposable fleet recheck rejected: {error:?}"))?;
    if unchanged_php_inventory(&first, &second, &records, &audit).is_err() {
        // Static field names only: never emit either inspect response, Env,
        // labels, paths, credentials or identities while diagnosing drift.
        if let (Some(a), Some(b)) = (
            first.containers().get(&container_id),
            second.containers().get(&container_id),
        ) {
            if let (Ok(a), Ok(b)) = (
                serde_json::to_value(&a.inspect),
                serde_json::to_value(&b.inspect),
            ) {
                for (category, pointer) in [
                    ("config", "/Config"),
                    ("host", "/HostConfig"),
                    ("masked_paths", "/HostConfig/MaskedPaths"),
                    ("readonly_paths", "/HostConfig/ReadonlyPaths"),
                    ("state", "/State"),
                    ("network", "/NetworkSettings"),
                    ("exec", "/ExecIDs"),
                    ("graph", "/GraphDriver"),
                    ("mounts", "/Mounts"),
                ] {
                    if a.pointer(pointer) != b.pointer(pointer) {
                        eprintln!("disposable_metadata_changed={category}");
                    }
                }
            }
        }
        if first.networks().get(&network_id) != second.networks().get(&network_id) {
            eprintln!("disposable_metadata_changed=network_inspect");
        }
        return Err("disposable inventory changed".into());
    }
    unchanged_native_inventory(&first, &second, &native_records)
        .map_err(|_| "disposable native SFTP inventory changed")?;
    snapshots
        .revalidate_approved(&approved_records, 1)
        .await
        .map_err(|error| format!("disposable database changed: {error:?}"))?;
    native_snapshots
        .revalidate(&native_records, 300)
        .await
        .map_err(|error| format!("disposable native SFTP database changed: {error:?}"))?;
    let ledger = Ledger::new(
        Policy {
            memory_reserve_bytes: 512 * 1024 * 1024,
            max_load_per_cpu: 1.0,
            max_cpu_some_avg10: 10.0,
            max_io_some_avg10: 10.0,
            max_io_full_avg10: 10.0,
            max_memory_some_avg10: 10.0,
            max_memory_full_avg10: 10.0,
        },
        1,
        100,
    )
    .map_err(|_| "invalid disposable resource ledger")?;
    let prepared = PreparedRuntime::new(
        fleet,
        docker.clone(),
        LinuxMetrics {
            cgroup_root: "/sys/fs/cgroup".into(),
            workload_scope: "/sys/fs/cgroup".into(),
        },
        ledger,
        writer,
        StartupConfig::default(),
    )
    .map_err(|error| format!("disposable startup rejected: {error:?}"))?;
    let reserved = prepared
        .reservation_summary()
        .map_err(|error| format!("cannot read recovered budget: {error:?}"))?;
    let expected = zawertun_resource_policy::reservations::ReservationSummary {
        projects: usize::from(expect_running),
        memory_bytes: u64::from(expect_running) * 128 * 1024 * 1024,
        cpu_millis: u64::from(expect_running) * 250,
        ..Default::default()
    };
    if reserved != expected {
        return Err(format!(
            "disposable recovered budget mismatch: {reserved:?}"
        ));
    }
    if prepared.summary().projects != 1
        || prepared.summary().running_projects != usize::from(expect_running)
        || prepared.summary().companions != 1
        || prepared.summary().running_companions != 0
    {
        return Err("disposable prepared fleet did not retain stopped native SFTP".into());
    }
    let store = IntentStore::new(pool.clone());
    let guard = ApprovedPhpStartGuard::new(
        snapshots.clone(),
        approved_records.clone(),
        2,
        Duration::from_secs(3),
    )
    .ok_or("invalid disposable start guard")?;
    let pending = prepared
        .recover(
            Scheduler::new(1, 8, Duration::from_secs(5)).ok_or("invalid disposable scheduler")?,
            guard,
            store.clone(),
        )
        .await
        .map_err(|error| format!("disposable recovery rejected: {error:?}"))?;
    if pending.summary().running != usize::from(expect_running) || pending.summary().projects != 1 {
        return Err("unexpected recovered disposable fleet state".into());
    }
    if mode != Mode::Exercise {
        // Keep ownership in PendingActivation. A matching fleet alone cannot
        // prove consumer quiescence. Never construct commands on this path.
        if pending.summary().suspended != 0
            || pending.summary().manual_stop_pending != 0
            || store
                .load(project, owner)
                .await
                .map_err(|_| "recovered intent missing")?
                != records[0].intent
        {
            return Err("disposable recovery intent mismatch".into());
        }
        if mode == Mode::AuditRunning {
            // A container ID survives a Docker restart. Confirm the same
            // process and configuration still back the reconstructed charge.
            let last = discover(&reader, DiscoveryConfig::default())
                .await
                .map_err(|_| "running recovery rediscovery failed")?;
            if last.containers().len() != 2
                || last.networks().len() != 2
                || last.volumes().len() != 1
            {
                return Err("unexpected inventory at recovery completion".into());
            }
            verify_approved_php_snapshot(&last, &approved_records, &image, &audit)
                .map_err(|_| "running PHP failed final audit")?;
            verify_native_snapshot(&last, &native_records, &native_image, &native_audit)
                .map_err(|_| "SFTP failed final recovery audit")?;
            unchanged_php_inventory(&second, &last, &records, &audit)
                .map_err(|_| "running PHP changed during recovery")?;
            unchanged_native_inventory(&second, &last, &native_records)
                .map_err(|_| "SFTP changed during recovery")?;
            snapshots
                .revalidate_approved(&approved_records, 1)
                .await
                .map_err(|_| "running PHP approval changed during recovery")?;
            native_snapshots
                .revalidate(&native_records, 300)
                .await
                .map_err(|_| "SFTP approval changed during recovery")?;
        }
        let witness = witness.ok_or("recovery marker missing")?;
        witness
            .revalidate()
            .map_err(|_| "recovery marker changed")?;
        if std::env::var("ZAWERTUN_TEST_PAUSE_RECOVERY").as_deref() == Ok("1") {
            println!("recovery_pending_activation=false writer_lock_held=true");
            tokio::time::sleep(Duration::from_secs(30)).await;
            return Err("recovery interruption deadline exceeded".into());
        }
        drop(pending);
        return Ok(());
    }
    // This fixture has no active gateway, SSH/SFTP, exec or background session;
    // both managed containers were stopped under our exclusive writer lease.
    let commands = pending
        .activate_commands_after_quiescence(store.clone(), CommandConfig::default())
        .await
        .map_err(|error| format!("disposable command activation rejected: {error:?}"))?;
    let idle_test = match env::var("ZAWERTUN_TEST_IDLE_SECONDS") {
        Ok(value) if value == "60" => Some(60),
        Ok(value) if value == "600" => Some(600),
        Err(env::VarError::NotPresent) => None,
        _ => return Err("invalid disposable idle timeout".into()),
    };
    let supervisor = commands
        .idle_supervisor(SupervisorConfig {
            interval: Duration::from_secs(1),
            idle_timeout: Duration::from_secs(idle_test.unwrap_or(600)),
            ..SupervisorConfig::default()
        })
        .map_err(|error| format!("disposable supervisor rejected: {error:?}"))?;
    // Exercise the real transport and SO_PEERCRED adapter, rather than calling
    // the coordinator directly for the manual command. The directory is 0700;
    // permission 0600 is installed before accepting any connection.
    let control_path = projects
        .parent()
        .ok_or("invalid disposable runtime root")?
        .join("control.sock");
    let (listener, control_socket) =
        PrivateSocket::bind(&control_path).map_err(|_| "private control_socket bind failed")?;
    let (shutdown, shutdown_requested) = tokio::sync::oneshot::channel::<()>();
    let app = runtime_api::router(commands.clone(), unsafe { libc::geteuid() });
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<UnixPeer>(),
        )
        .with_graceful_shutdown(async {
            let _ = shutdown_requested.await;
        })
        .await
    });
    // Own the daemon-style loop; the fixture must not drive individual sweeps.
    // The short idle timeout is restricted to this disposable exercise.
    let (supervisor_shutdown, supervisor_requested) = tokio::sync::watch::channel(false);
    let (reports, mut observed_sweeps) = tokio::sync::watch::channel(SweepReport::default());
    let supervisor_task = tokio::spawn(supervisor.run_reporting(supervisor_requested, reports));
    let exercise = async {
        let lab = control_path.parent().ok_or("missing lab directory")?;
        // The backend must wake the initially stopped PHP container through
        // the HTTP lease alone. Only the lab manager can observe its address.
        let socket=lab.join("http.sock");
        let (listener, http_socket) = PrivateSocket::bind(&socket)
            .map_err(|_| "private http_socket bind failed")?;
        let (http_shutdown,stop_http)=tokio::sync::oneshot::channel();
        use zawertun_runtime_inspector::http_bridge::{self,HttpPin};
        let pins=std::collections::HashMap::from([(project,HttpPin{owner,container:container_id.clone(),network:network_id.clone()})]);
        let bridge=tokio::spawn(http_bridge::listen(listener,commands.clone(),docker.clone(),pins,unsafe { libc::geteuid() },stop_http));
        let admitted = tokio::time::Instant::now();
        signal_terminal(&lab.join("http-admitted"))?;
        if let Some(seconds) = idle_test {
            wait_for_signal(&lab.join("edge-finished"), 85).await?;
            wait_for_idle_stop(&mut observed_sweeps, admitted, seconds).await?;
            for running in [false, true] {
                if running {
                    wait_for_signal(&lab.join("idle-awake"), 45).await?;
                }
                let actual = docker.inspect_container(&container_id, None).await
                    .map_err(|_| "idle cycle inspection failed")?;
                let state = actual.state.ok_or("idle cycle state unavailable")?;
                let intent = store.load(project, owner).await.map_err(|_| "idle cycle intent unavailable")?;
                if actual.id.as_ref() != Some(&container_id)
                    || state.running != Some(running)
                    || state.oom_killed != Some(false)
                    || intent != records[0].intent
                    || intent.desired != Desired::Enabled
                {
                    return Err("idle cycle changed PHP identity, state or intent".into());
                }
                signal_terminal(&lab.join(if running { "idle-verified" } else { "idle-stopped" }))?;
            }
            eprintln!("idle_sleep_seconds={seconds} parallel_http_rewake=2 intent_unchanged=true");
        }
        wait_for_signal(&lab.join("http-finished"),95).await?;
        let term_path = lab.join("terminal.sock");
        let (listener, terminal_socket) = PrivateSocket::bind(&term_path)
            .map_err(|_| "private terminal_socket bind failed")?;
        let (terminal_shutdown,stop_accepting)=tokio::sync::oneshot::channel();
        let session=tokio::spawn(zawertun_runtime_inspector::terminal_listener::listen(
            listener,commands.clone(),unsafe{libc::geteuid()},stop_accepting,
        ));
        signal_terminal(&lab.join("terminal-admitted"))?;
        wait_for_signal(&lab.join("terminal-active"),40).await?;
        stop_over_socket(
            control_path.clone(),
            project,
            owner,
            records[0].intent.version,
        )
        .await?;
        let stopped = store
            .load(project, owner)
            .await
            .map_err(|_| "disposable stopped intent unavailable")?;
        if stopped.desired != Desired::ManualStopped
            || stopped.version.epoch != records[0].intent.version.epoch
            || stopped.version.revision
                != records[0]
                    .intent
                    .version
                    .revision
                    .checked_add(1)
                    .ok_or("disposable command revision exhausted")?
            || docker
                .inspect_container(&container_id, None)
                .await
                .map_err(|_| "disposable active inspection failed")?
                .state
                .and_then(|s| s.running)
                != Some(true)
        {
            return Err("disposable active lease did not protect running PHP".into());
        }
        // A live PHP response and both shells must survive two new
        // supervisor sweeps after the manual stop has committed.
        observed_sweeps.borrow_and_update();
        verify_active_sweeps(&mut observed_sweeps).await?;
        signal_terminal(&lab.join("http-release"))?;
        wait_for_signal(&lab.join("http-drained"),10).await?;
        // Only the real terminal should now keep the manual drain open.
        // Consume any pre-completion report before waiting for fresh sweeps.
        observed_sweeps.borrow_and_update();
        verify_active_sweeps(&mut observed_sweeps).await?;
        if docker
            .inspect_container(&container_id, None)
            .await
            .map_err(|_| "disposable terminal container inspection failed")?
            .state
            .and_then(|state| state.running)
            != Some(true)
        {
            return Err("manual drain stopped an active terminal".into());
        }
        terminal_shutdown.send(()).map_err(|_|"terminal listener stopped early")?;
        signal_terminal(&lab.join("terminal-draining"))?;
        let report=tokio::time::timeout(Duration::from_secs(20), session)
            .await
            .map_err(|_| "terminal drain timeout")?
            .map_err(|_| "terminal task failed")?
            .map_err(|_|"terminal exit unconfirmed")?;
        if report.exited!=2||report.nonzero!=0||report.refused!=0||report.overloaded!=0{
            return Err("unexpected terminal drain report".into());
        }
        http_shutdown.send(()).map_err(|_|"HTTP bridge stopped early")?;
        let served=tokio::time::timeout(Duration::from_secs(5),bridge).await
            .map_err(|_|"HTTP bridge drain timeout")?.map_err(|_|"HTTP bridge failed")??;
        // One composed gateway wake, a Caddy read, eight reader exchanges and the draining request.
        let expected = if idle_test.is_some() {13} else {11};
        if served!=expected {return Err(format!("expected {expected} confirmed HTTP exchanges, got {served}"));}
        terminal_socket.remove().map_err(|_|"terminal socket cleanup failed")?;
        http_socket.remove().map_err(|_|"HTTP socket cleanup failed")?;
        eprintln!("private_http_bridge=true relayed={served}");
        eprintln!("rust_terminal_exec=true terminal_exit_before_release=true terminal_disconnect_recovered=true");
        tokio::time::timeout(Duration::from_secs(40), async {
            loop {
                observed_sweeps
                    .changed()
                    .await
                    .map_err(|_| "disposable supervisor reports closed")?;
                let drained = *observed_sweeps.borrow_and_update();
                if drained.failed != 0 || drained.timed_out != 0 {
                    return Err("disposable background drain failed");
                }
                if drained.stopped == 1 && drained.manual_stopped == 1 {
                    return Ok(());
                }
            }
        })
        .await
        .map_err(|_| "disposable background manual drain timed out")?
        .map_err(str::to_owned)?;
        if commands.wake(owner, project, Duration::from_secs(3)).await
            != Err(CommandError::Local(ControlError::Disabled))
        {
            return Err("disposable manual stop unexpectedly allowed wake".into());
        }
        if docker
            .inspect_container(&container_id, None)
            .await
            .map_err(|_| "disposable stopped inspection failed")?
            .state
            .and_then(|s| s.running)
            != Some(false)
        {
            return Err("disposable runtime did not confirm PHP stop".into());
        }
        if docker
            .inspect_container(&sftp_container_id, None)
            .await
            .map_err(|_| "disposable native SFTP final inspection failed")?
            .state
            .and_then(|s| s.running)
            != Some(false)
        {
            return Err("disposable runtime changed stopped native SFTP state".into());
        }
        let saved = store
            .load(project, owner)
            .await
            .map_err(|_| "disposable final intent unavailable")?;
        if saved != stopped || saved.desired != Desired::ManualStopped {
            return Err("disposable durable stop not confirmed".into());
        }
        Ok::<(), String>(())
    }
    .await;
    let _ = supervisor_shutdown.send(true);
    let supervisor_result = tokio::time::timeout(Duration::from_secs(35), supervisor_task).await;
    let _ = shutdown.send(());
    tokio::time::timeout(Duration::from_secs(20), server)
        .await
        .map_err(|_| "disposable control shutdown unconfirmed")?
        .map_err(|_| "disposable control server failed")?
        .map_err(|_| "disposable control server failed")?;
    drop(control_socket);
    exercise?;
    supervisor_result
        .map_err(|_| "disposable supervisor shutdown unconfirmed")?
        .map_err(|_| "disposable supervisor task failed")?;
    drop(commands);
    let _ = tokio::time::timeout(Duration::from_secs(3), pool.close()).await;
    Ok(())
}

async fn verify_active_sweeps(
    observed_sweeps: &mut tokio::sync::watch::Receiver<SweepReport>,
) -> Result<(), String> {
    for _ in 0..2 {
        tokio::time::timeout(Duration::from_secs(10), observed_sweeps.changed())
            .await
            .map_err(|_| "disposable active supervisor tick timed out")?
            .map_err(|_| "disposable supervisor reports closed")?;
        let active = *observed_sweeps.borrow_and_update();
        if active.examined != 1
            || active.stopped != 0
            || active.failed != 0
            || active.timed_out != 0
        {
            return Err("disposable background supervisor violated active lease".into());
        }
    }
    Ok(())
}

async fn wait_for_idle_stop(
    sweeps: &mut tokio::sync::watch::Receiver<SweepReport>,
    admitted: tokio::time::Instant,
    seconds: u64,
) -> Result<(), String> {
    tokio::time::timeout(Duration::from_secs(seconds + 35), async {
        loop {
            let report = *sweeps.borrow_and_update();
            if report.failed != 0 || report.timed_out != 0 || report.manual_stopped != 0 {
                return Err(format!("disposable idle sweep failed: {report:?}"));
            }
            if report.stopped != 0 {
                if report.stopped != 1 || admitted.elapsed() < Duration::from_secs(seconds) {
                    return Err("unexpected or premature PHP idle stop".into());
                }
                return Ok(());
            }
            sweeps.changed().await.map_err(|_| "idle reports closed")?;
        }
    })
    .await
    .map_err(|_| "PHP did not sleep before the idle deadline")?
}
