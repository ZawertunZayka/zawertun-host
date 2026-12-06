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
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    str::FromStr,
    time::Duration,
};
use uuid::Uuid;
use zawertun_project_lifecycle::LeaseKind;
use zawertun_resource_policy::{reservations::Ledger, Policy};
use zawertun_runtime_inspector::{
    budget::LinuxMetrics,
    commands::{Application, CommandConfig, CommandError},
    control::ControlError,
    discovery::{discover, DiscoveryConfig, DockerInventoryReader},
    fleet_profile::{verify_fleet, TrustedProject},
    intent::IntentGuard,
    inventory::ResourceCeilings,
    php_audit::{parse_network_pins, unchanged_php_inventory, verify_php_snapshot, PhpAuditConfig},
    php_profile::{LsmExpectation, PhpPolicy},
    startup::{PreparedRuntime, StartupConfig},
    supervisor::SupervisorConfig,
    writer_lock::WriterLock,
};
use zawertun_runtime_store::{php::PhpSnapshotStore, Desired, IntentStore};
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
    unchanged_php_inventory(&first, &second, &records, &audit)
        .map_err(|_| "disposable inventory changed")?;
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
    let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
    loop {
        match commands.wake(owner, project, Duration::from_secs(10)).await {
            Ok(()) => break,
            Err(CommandError::Local(ControlError::ResourceDenied | ControlError::Busy))
                if tokio::time::Instant::now() < deadline =>
            {
                tokio::time::sleep(Duration::from_secs(1)).await
            }
            Err(error) => return Err(format!("disposable wake rejected: {error:?}")),
        }
    }
    let lease = commands
        .acquire(owner, project, LeaseKind::Http)
        .await
        .map_err(|error| format!("disposable lease rejected: {error:?}"))?;
    let stopped = commands
        .set_desired(
            owner,
            owner,
            project,
            records[0].intent.version,
            Desired::ManualStopped,
            Duration::from_secs(30),
        )
        .await
        .map_err(|error| format!("disposable stop command rejected: {error:?}"))?;
    if stopped.application != Application::Draining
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
    drop(lease);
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
    if saved != stopped.intent || saved.desired != Desired::ManualStopped {
        return Err("disposable durable stop not confirmed".into());
    }
    drop(supervisor);
    drop(commands);
    let _ = tokio::time::timeout(Duration::from_secs(3), pool.close()).await;
    Ok(())
}
