//! Experimental private inspection/audits; Docker mutations only in the guarded disposable CI exercise.
use std::{
    env,
    os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt},
    path::PathBuf,
    str::FromStr,
    time::Duration,
};
use tokio::net::UnixListener;
use zawertun_runtime_inspector::{docker_transport::connect_with_pinned_api, router, Inspector};
mod runtime_exercise;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if env::var("ZAWERTUN_EXPERIMENTAL_RUNTIME").as_deref() != Ok("1") {
        return Err("set ZAWERTUN_EXPERIMENTAL_RUNTIME=1 for the isolated experiment".into());
    }
    let args: Vec<_> = env::args_os().collect();
    if args.len() == 3 && args[1] == "--audit-pending-stop" {
        let socket = args[2].to_str().ok_or("invalid Docker socket path")?;
        runtime_exercise::run(socket, runtime_exercise::Mode::AuditPendingStop)
            .await
            .map_err(std::io::Error::other)?;
        println!(
            "manual_stop_pending=1 fence_retained=true writer_ready=false host_attestation=false"
        );
        return Ok(());
    }
    if args.len() == 3 && args[1] == "--audit-stopped-recovery" {
        let socket = args[2].to_str().ok_or("invalid Docker socket path")?;
        runtime_exercise::run(socket, runtime_exercise::Mode::AuditStopped)
            .await
            .map_err(std::io::Error::other)?;
        println!(
            "recovered_manual_stop=1 fence_retained=true writer_ready=false host_attestation=false"
        );
        return Ok(());
    }
    if args.len() == 3 && args[1] == "--exercise-php-runtime" {
        let socket = args[2].to_str().ok_or("invalid Docker socket path")?;
        runtime_exercise::run(socket, runtime_exercise::Mode::Exercise)
            .await
            .map_err(std::io::Error::other)?;
        println!("php_runtime_exercised=1 writer_ready=false host_attestation=false");
        return Ok(());
    }
    if args.len() == 3 && (args[1] == "--audit-php" || args[1] == "--audit-approved-php") {
        let socket = args[2].to_str().ok_or("invalid Docker socket path")?;
        let summary = run_php_audit(socket, args[1] == "--audit-approved-php")
            .await
            .map_err(std::io::Error::other)?;
        println!(
            "php_metadata_verified={} running={} writer_ready=false host_attestation=false",
            summary.projects, summary.running
        );
        return Ok(());
    }
    if args.len() == 3 && args[1] == "--audit-native-sftp" {
        let socket = args[2].to_str().ok_or("invalid Docker socket path")?;
        let summary = run_native_audit(socket)
            .await
            .map_err(std::io::Error::other)?;
        println!(
            "native_sftp_metadata_verified={} running={} writer_ready=false host_attestation=false",
            summary.projects, summary.running
        );
        return Ok(());
    }

    if args.len() != 3 {
        return Err("usage: zawertun-runtime-inspector DOCKER_SOCKET PRIVATE_SOCKET | --audit-native-sftp DOCKER_SOCKET | --audit-php DOCKER_SOCKET | --audit-approved-php DOCKER_SOCKET".into());
    }
    let socket = PathBuf::from(&args[2]);
    let parent = socket.parent().ok_or("socket needs a private directory")?;
    let directory = std::fs::symlink_metadata(parent)?;
    // The parent is private before bind, preventing a world-accessible window.
    if !directory.file_type().is_dir()
        || directory.mode() & 0o077 != 0
        || directory.uid() != unsafe { libc::geteuid() }
    {
        return Err("socket directory must be owned by the current user and mode 0700".into());
    }
    let docker_path = PathBuf::from(&args[1]);
    let docker_path = docker_path.to_str().ok_or("invalid Docker socket path")?;
    let docker = connect_with_pinned_api(docker_path, 5).await?;
    let listener = UnixListener::bind(&socket)?; // refuses to overwrite an existing socket or file
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    let original = std::fs::symlink_metadata(&socket)?;
    tracing::info!("experimental read-only runtime inspector started");
    let result = axum::serve(listener, router(Inspector::new(docker)))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await;
    // Do not unlink a replacement at this pathname.
    if let Ok(now) = std::fs::symlink_metadata(&socket) {
        if now.file_type().is_socket() && now.dev() == original.dev() && now.ino() == original.ino()
        {
            let _ = std::fs::remove_file(&socket);
        }
    }
    result?;
    Ok(())
}

async fn run_php_audit(
    socket: &str,
    require_approved: bool,
) -> Result<zawertun_runtime_inspector::php_audit::PhpAuditSummary, String> {
    use sqlx::{
        postgres::{PgConnectOptions, PgPoolOptions},
        ConnectOptions,
    };
    use zawertun_runtime_inspector::{
        discovery::{discover, DiscoveryConfig, DockerInventoryReader},
        php_audit::{
            parse_network_pins, unchanged_php_inventory, verify_approved_php_snapshot,
            verify_php_snapshot, PhpAuditConfig,
        },
    };
    use zawertun_runtime_store::php::PhpSnapshotStore;
    let private =
        |name| env::var(name).map_err(|_| "missing private audit configuration".to_owned());
    let uri = private("ZAWERTUN_AUDIT_DATABASE_URL")?;
    if uri.len() > 8192 {
        return Err("invalid audit connection configuration".into());
    }
    let image_id = private("ZAWERTUN_AUDIT_PHP_IMAGE_ID")?;
    if !image_id.strip_prefix("sha256:").is_some_and(|id| {
        id.len() == 64
            && id
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    }) {
        return Err("invalid approved image identity".into());
    }
    let apparmor = private("ZAWERTUN_AUDIT_APPARMOR_PROFILE")?;
    if apparmor.is_empty()
        || apparmor.len() > 256
        || apparmor.contains("unconfined")
        || !apparmor
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:/-".contains(&c))
    {
        return Err("invalid independent AppArmor policy".into());
    }
    let projects = PathBuf::from(private("ZAWERTUN_AUDIT_PROJECTS_ROOT")?);
    let networks = parse_network_pins(&private("ZAWERTUN_AUDIT_PHP_NETWORKS")?)
        .map_err(|_| "invalid independent PHP network policy")?;
    let options = PgConnectOptions::from_str(&uri)
        .map_err(|_| "invalid audit connection configuration")?
        .disable_statement_logging();
    let pool = tokio::time::timeout(
        Duration::from_secs(5),
        PgPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(Duration::from_secs(3))
            .connect_with(options),
    )
    .await
    .map_err(|_| "audit database connection timed out")?
    .map_err(|_| "audit database unavailable")?;
    let result = tokio::time::timeout(Duration::from_secs(180), async {
        let store = PhpSnapshotStore::new(pool.clone());
        let approved = if require_approved {
            Some(
                store
                    .approved_snapshot(100)
                    .await
                    .map_err(|error| format!("approved PHP snapshot rejected: {error:?}"))?,
            )
        } else {
            None
        };
        let records = match &approved {
            Some(records) => records
                .iter()
                .map(|record| record.project.clone())
                .collect(),
            None => store
                .snapshot(100)
                .await
                .map_err(|error| format!("PHP snapshot rejected: {error:?}"))?,
        };
        let docker = connect_with_pinned_api(socket, 5)
            .await
            .map_err(|error| format!("audit Docker transport rejected: {error}"))?;
        let image = docker
            .inspect_image(&image_id)
            .await
            .map_err(|_| "approved audit image unavailable".to_owned())?;
        let reader = DockerInventoryReader(docker);
        let config = PhpAuditConfig {
            image_id: &image_id,
            apparmor_profile: &apparmor,
            projects_root: &projects,
            networks: &networks,
        };
        let first = discover(&reader, DiscoveryConfig::default())
            .await
            .map_err(|error| format!("audit discovery rejected: {error:?}"))?;
        let verify = |inventory: &_| match &approved {
            Some(records) => verify_approved_php_snapshot(inventory, records, &image, &config),
            None => verify_php_snapshot(inventory, &records, &image, &config),
        };
        let summary = verify(&first).map_err(|error| format!("PHP audit rejected: {error:?}"))?;
        let second = discover(&reader, DiscoveryConfig::default())
            .await
            .map_err(|error| format!("audit rediscovery rejected: {error:?}"))?;
        verify(&second).map_err(|error| format!("PHP re-audit rejected: {error:?}"))?;
        unchanged_php_inventory(&first, &second, &records, &config)
            .map_err(|error| format!("PHP audit changed: {error:?}"))?;
        match &approved {
            Some(records) => store.revalidate_approved(records, 100).await,
            None => store.revalidate(&records, 100).await,
        }
        .map_err(|error| format!("PHP database changed: {error:?}"))?;
        Ok::<_, String>(summary)
    })
    .await
    .map_err(|_| "PHP audit timed out".to_owned())
    .and_then(|value| value);
    let _ = tokio::time::timeout(Duration::from_secs(3), pool.close()).await;
    result
}

// One-shot diagnostics use the existing executable, no additional daemon or
// listener. Missing private configuration fails closed; never read .env or
// echo credentials/keys/configuration from driver errors.
async fn run_native_audit(
    socket: &str,
) -> Result<zawertun_runtime_inspector::native_audit::NativeAuditSummary, String> {
    use sqlx::{
        postgres::{PgConnectOptions, PgPoolOptions},
        ConnectOptions,
    };
    use zawertun_runtime_inspector::{
        discovery::{discover, DiscoveryConfig, DockerInventoryReader},
        native_audit::{unchanged_native_inventory, verify_native_snapshot, NativeAuditConfig},
    };
    use zawertun_runtime_store::sftp::SftpSnapshotStore;
    let private =
        |name| env::var(name).map_err(|_| "missing private audit configuration".to_owned());
    let uri = private("ZAWERTUN_AUDIT_DATABASE_URL")?;
    if uri.len() > 8192 {
        return Err("invalid audit connection configuration".into());
    }
    let image_id = private("ZAWERTUN_AUDIT_SFTP_IMAGE_ID")?;
    if !image_id.strip_prefix("sha256:").is_some_and(|id| {
        id.len() == 64
            && id
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    }) {
        return Err("invalid approved image identity".into());
    }
    let apparmor = private("ZAWERTUN_AUDIT_APPARMOR_PROFILE")?;
    if apparmor.is_empty()
        || apparmor.len() > 256
        || apparmor.contains("unconfined")
        || !apparmor
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.:/-".contains(&c))
    {
        return Err("invalid independent AppArmor policy".into());
    }
    let projects = PathBuf::from(private("ZAWERTUN_AUDIT_PROJECTS_ROOT")?);
    let secrets = PathBuf::from(private("ZAWERTUN_AUDIT_SECRETS_ROOT")?);
    let options = PgConnectOptions::from_str(&uri)
        .map_err(|_| "invalid audit connection configuration")?
        .disable_statement_logging();
    let pool = tokio::time::timeout(
        Duration::from_secs(5),
        PgPoolOptions::new()
            .max_connections(2)
            .acquire_timeout(Duration::from_secs(3))
            .connect_with(options),
    )
    .await
    .map_err(|_| "audit database connection timed out")?
    .map_err(|_| "audit database unavailable")?;
    let result = tokio::time::timeout(Duration::from_secs(180), async {
        let store = SftpSnapshotStore::new(pool.clone());
        let records = store
            .snapshot(300)
            .await
            .map_err(|error| format!("audit snapshot rejected: {error:?}"))?;
        let docker = connect_with_pinned_api(socket, 5)
            .await
            .map_err(|error| format!("audit Docker transport rejected: {error}"))?;
        let image = docker
            .inspect_image(&image_id)
            .await
            .map_err(|_| "approved audit image unavailable".to_owned())?;
        let reader = DockerInventoryReader(docker);
        let first = discover(&reader, DiscoveryConfig::default())
            .await
            .map_err(|error| format!("audit discovery rejected: {error:?}"))?;
        let config = NativeAuditConfig {
            image_id: &image_id,
            apparmor_profile: &apparmor,
            projects_root: &projects,
            secrets_root: &secrets,
        };
        let summary = verify_native_snapshot(&first, &records, &image, &config)
            .map_err(|error| format!("native SFTP audit rejected: {error:?}"))?;
        let second = discover(&reader, DiscoveryConfig::default())
            .await
            .map_err(|error| format!("audit rediscovery rejected: {error:?}"))?;
        verify_native_snapshot(&second, &records, &image, &config)
            .map_err(|error| format!("native SFTP re-audit rejected: {error:?}"))?;
        unchanged_native_inventory(&first, &second, &records)
            .map_err(|error| format!("audit changed: {error:?}"))?;
        store
            .revalidate(&records, 300)
            .await
            .map_err(|error| format!("audit database changed: {error:?}"))?;
        Ok::<_, String>(summary)
    })
    .await
    .map_err(|_| "native SFTP audit timed out".to_owned())
    .and_then(|value| value);
    let _ = tokio::time::timeout(Duration::from_secs(3), pool.close()).await;
    result
}
