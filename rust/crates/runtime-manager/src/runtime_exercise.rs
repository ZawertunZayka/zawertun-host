//! Actual executable composition proof, restricted to the disposable CI lab.
//! Not a deployment mode or public API. A failure is an uncertain lab outcome:
//! its independent fixture must stop/remove its exact owned resources before
//! another writer is admitted. No automatic production handoff is attempted.
use bollard::{Docker, API_DEFAULT_VERSION};
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    ConnectOptions,
};
use std::{
    collections::BTreeMap,
    env,
    fs::{File, OpenOptions},
    os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    str::FromStr,
    time::Duration,
};
use uuid::Uuid;
use zawertun_resource_policy::{reservations::Ledger, Policy};
use zawertun_runtime_inspector::{
    budget::LinuxMetrics,
    commands::{CommandConfig, CommandError},
    control::ControlError,
    discovery::{discover, DiscoveryConfig, DockerInventoryReader},
    fleet_profile::{verify_fleet, TrustedProject},
    intent::IntentGuard,
    inventory::ResourceCeilings,
    php_audit::{parse_network_pins, unchanged_php_inventory, verify_php_snapshot, PhpAuditConfig},
    php_profile::{LsmExpectation, PhpPolicy},
    runtime_api::{self, UnixPeer},
    startup::{PreparedRuntime, StartupConfig},
    supervisor::SupervisorConfig,
    writer_lock::WriterLock,
};
use zawertun_runtime_store::{php::PhpSnapshotStore, Desired, IntentStore, Version};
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

async fn begin_http_activity(socket: PathBuf, project: Uuid, owner: Uuid) -> Result<Uuid, String> {
    let base = format!("/v1/projects/{project}/owners/{owner}/activity");
    let reserved = control_request(
        socket.clone(),
        "POST",
        format!("{base}/reserve"),
        Some(serde_json::json!({"kind":"http"})),
    )
    .await?;
    let token_text = reserved
        .body
        .get("token")
        .and_then(serde_json::Value::as_str)
        .ok_or("disposable activity reservation invalid")?;
    let token =
        Uuid::parse_str(token_text).map_err(|_| "disposable activity reservation invalid")?;
    if reserved.status != 201
        || token.is_nil()
        || token.to_string() != token_text
        || reserved.body["state"] != "reserved"
        || reserved.body["kind"] != "http"
    {
        return Err("disposable activity reservation not confirmed".into());
    }
    let mut response = control_request(
        socket.clone(),
        "POST",
        format!("{base}/{token}/start"),
        None,
    )
    .await?;
    if response.status != 202 {
        return Err("disposable activity start not accepted".into());
    }
    // The registry can spend up to 60 seconds retrying admission that is known
    // to have made no mutation. Leave bounded room for Docker and the lease.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(90);
    loop {
        if response.body["token"] != token.to_string() || response.body["kind"] != "http" {
            return Err("disposable activity identity mismatch".into());
        }
        match response.body["state"].as_str() {
            Some("active") => return Ok(token),
            Some("starting") if tokio::time::Instant::now() < deadline => (),
            // Neither failed outcomes nor unknown starts are blindly retried.
            _ => return Err("disposable activity did not become active".into()),
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        response = control_request(socket.clone(), "GET", format!("{base}/{token}"), None).await?;
        if response.status != 200 {
            return Err("disposable activity status unavailable".into());
        }
    }
}

struct PrivateSocket {
    path: PathBuf,
    dev: u64,
    ino: u64,
}
impl Drop for PrivateSocket {
    fn drop(&mut self) {
        if let Ok(now) = std::fs::symlink_metadata(&self.path) {
            if now.file_type().is_socket() && now.dev() == self.dev && now.ino() == self.ino {
                let _ = std::fs::remove_file(&self.path);
            }
        }
    }
}

pub async fn run(socket: &str) -> Result<(), String> {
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
    if !full_id(&container_id)
        || !full_id(&network_id)
        || !image_id.strip_prefix("sha256:").is_some_and(full_id)
    {
        return Err("invalid disposable runtime pins".into());
    }
    let projects = PathBuf::from(private("ZAWERTUN_TEST_PROJECTS_ROOT")?);
    let directory = lab_directory(&projects, project)?;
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
    let records = snapshots
        .snapshot(1)
        .await
        .map_err(|error| format!("disposable PHP snapshot rejected: {error:?}"))?;
    if records.len() != 1
        || records[0].intent.project != project
        || records[0].intent.owner != owner
        || records[0].container_id != container_id
        || !records[0].intent.eligible
        || records[0].intent.desired != Desired::Enabled
        || records[0].slug != "ci-php-lab"
        || records[0].memory_mib != 128
    {
        return Err("disposable PHP database identity mismatch".into());
    }
    let docker = Docker::connect_with_unix(socket, 5, API_DEFAULT_VERSION)
        .map_err(|_| "disposable Docker unavailable")?;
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
    let entrypoint: Vec<_> = defaults
        .entrypoint
        .as_ref()
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect();
    let command: Vec<_> = defaults
        .cmd
        .as_ref()
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect();
    let mut environment = BTreeMap::new();
    for value in defaults.env.as_ref().into_iter().flatten() {
        let (key, value) = value
            .split_once('=')
            .ok_or("invalid disposable image environment")?;
        if environment
            .insert(key.to_owned(), value.to_owned())
            .is_some()
        {
            return Err("invalid disposable image environment".into());
        }
    }
    environment.insert("HOME".to_owned(), "/var/www/html".to_owned());
    environment.insert(
        "PS1".to_owned(),
        "project@ci-php-lab:/var/www/html$ ".to_owned(),
    );
    let environment: Vec<_> = environment
        .into_iter()
        .map(|(key, value)| format!("{key}={value}"))
        .collect();
    let environment_refs: Vec<_> = environment.iter().map(String::as_str).collect();
    let make_policy = || TrustedProject {
        project,
        owner,
        container_id: &container_id,
        php: PhpPolicy {
            resources: ResourceCeilings {
                memory_bytes: 128 * 1024 * 1024,
                nano_cpus: 250_000_000,
                pids: 64,
            },
            projects_root: &projects,
            image_id: &image_id,
            network_id: &network_id,
            lsm: LsmExpectation::AppArmor("docker-default"),
            expected_image_entrypoint: &entrypoint,
            expected_image_command: &command,
            expected_environment: &environment_refs,
        },
        php_infrastructure_ids: &[],
        net2ftp_ingress_ids: &[],
        companions: vec![],
    };
    let reader = DockerInventoryReader(docker.clone());
    let first = discover(&reader, DiscoveryConfig::default())
        .await
        .map_err(|error| format!("disposable discovery rejected: {error:?}"))?;
    if first.containers().len() != 1 {
        return Err("disposable fleet must contain only one stopped PHP container".into());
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
        || raw.inspect.state.as_ref().and_then(|s| s.running) != Some(false)
    {
        return Err("disposable PHP must be owned and initially stopped".into());
    }
    let first_fleet = verify_fleet(&first, vec![make_policy()])
        .map_err(|error| format!("disposable fleet rejected: {error:?}"))?;
    if first_fleet.projects().len() != 1 || first_fleet.projects()[0].project.running {
        return Err("disposable fleet must initially be stopped".into());
    }
    let second = discover(&reader, DiscoveryConfig::default())
        .await
        .map_err(|error| format!("disposable rediscovery rejected: {error:?}"))?;
    let fleet = verify_fleet(&second, vec![make_policy()])
        .map_err(|error| format!("disposable fleet recheck rejected: {error:?}"))?;
    let networks = parse_network_pins(&format!("{project}={network_id},-,-"))
        .map_err(|_| "invalid disposable network pin")?;
    let audit = PhpAuditConfig {
        image_id: &image_id,
        apparmor_profile: "docker-default",
        projects_root: &projects,
        networks: &networks,
    };
    verify_php_snapshot(&second, &records, &image, &audit)
        .map_err(|error| format!("disposable PHP policy rejected: {error:?}"))?;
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
    snapshots
        .revalidate(&records, 1)
        .await
        .map_err(|error| format!("disposable database changed: {error:?}"))?;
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
    let store = IntentStore::new(pool.clone());
    let guard = IntentGuard::new(store.clone(), 2, Duration::from_secs(3))
        .ok_or("invalid disposable start guard")?;
    let pending = prepared
        .recover(
            Scheduler::new(1, 8, Duration::from_secs(5)).ok_or("invalid disposable scheduler")?,
            guard,
            store.clone(),
        )
        .await
        .map_err(|error| format!("disposable recovery rejected: {error:?}"))?;
    if pending.summary().running != 0 || pending.summary().projects != 1 {
        return Err("disposable recovery did not establish stopped fleet".into());
    }
    // This fixture has no gateway, SSH/SFTP, exec, background or other project
    // services; all managed containers were stopped under our exclusive lease.
    let commands = pending
        .activate_commands_after_quiescence(store.clone(), CommandConfig::default())
        .await
        .map_err(|error| format!("disposable command activation rejected: {error:?}"))?;
    let mut supervisor = commands
        .idle_supervisor(SupervisorConfig::default())
        .map_err(|error| format!("disposable supervisor rejected: {error:?}"))?;
    // Exercise the real transport and SO_PEERCRED adapter, rather than calling
    // the coordinator directly for the manual command. The directory is 0700;
    // permission 0600 is installed before accepting any connection.
    let control_path = projects
        .parent()
        .ok_or("invalid disposable runtime root")?
        .join("control.sock");
    let listener = tokio::net::UnixListener::bind(&control_path)
        .map_err(|_| "disposable control bind failed")?;
    std::fs::set_permissions(&control_path, std::fs::Permissions::from_mode(0o600))
        .map_err(|_| "disposable control permissions failed")?;
    let original = std::fs::symlink_metadata(&control_path)
        .map_err(|_| "disposable control identity unavailable")?;
    let control_socket = PrivateSocket {
        path: control_path.clone(),
        dev: original.dev(),
        ino: original.ino(),
    };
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
    let exercise = async {
        let token = begin_http_activity(control_path.clone(), project, owner).await?;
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
        let active = supervisor.sweep().await;
        if active.stopped != 0 || active.failed != 0 || active.timed_out != 0 {
            return Err("disposable supervisor violated active lease".into());
        }
        let completed = control_request(
            control_path.clone(),
            "POST",
            format!("/v1/projects/{project}/owners/{owner}/activity/{token}/complete"),
            None,
        )
        .await?;
        if completed.status != 204 || completed.body != serde_json::Value::Null {
            return Err("disposable activity completion not confirmed".into());
        }
        let drained = supervisor.sweep().await;
        if drained.stopped != 1
            || drained.manual_stopped != 1
            || drained.failed != 0
            || drained.timed_out != 0
        {
            return Err("disposable manual drain failed".into());
        }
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
    let _ = shutdown.send(());
    tokio::time::timeout(Duration::from_secs(20), server)
        .await
        .map_err(|_| "disposable control shutdown unconfirmed")?
        .map_err(|_| "disposable control server failed")?
        .map_err(|_| "disposable control server failed")?;
    drop(control_socket);
    exercise?;
    drop(supervisor);
    drop(commands);
    let _ = tokio::time::timeout(Duration::from_secs(3), pool.close()).await;
    Ok(())
}
