//! Isolated experimental process. This does not replace the privileged broker.
use std::{
    env,
    fs::{File, OpenOptions},
    os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::PathBuf,
};
use tokio::net::UnixListener;
use zawertun_static_service::{
    listener::serve_bounded_with_keepalive, router, ReaderLimits, StaticRoot,
};

fn env_integer(key: &str, default: usize) -> Result<usize, Box<dyn std::error::Error>> {
    match env::var(key) {
        Err(env::VarError::NotPresent) => Ok(default),
        Ok(value) if !value.is_empty() && value.bytes().all(|c| c.is_ascii_digit()) => {
            Ok(value.parse()?)
        }
        _ => Err(format!("invalid {key}").into()),
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if env::var("ZAWERTUN_EXPERIMENTAL_STATIC").as_deref() != Ok("1") {
        return Err("set ZAWERTUN_EXPERIMENTAL_STATIC=1 for the isolated experiment".into());
    }
    let args: Vec<_> = env::args_os().collect();
    if args.len() != 3 {
        return Err("usage: zawertun-static-service PROJECTS_DIR PRIVATE_SOCKET".into());
    }
    let socket = PathBuf::from(&args[2]);
    let parent = socket.parent().ok_or("socket needs a private directory")?;
    let metadata = std::fs::symlink_metadata(parent)?;
    // Only the owner can access the parent; no unsafe interval while the socket is created.
    if !metadata.file_type().is_dir()
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != unsafe { libc::geteuid() }
    {
        return Err("socket directory must be owned by the current user and mode 0700".into());
    }
    let limits = ReaderLimits {
        workers: env_integer("ZAWERTUN_STATIC_WORKERS", 4)?,
        queued: env_integer("ZAWERTUN_STATIC_QUEUE", 32)?,
        queue_timeout: std::time::Duration::from_millis(
            env_integer("ZAWERTUN_STATIC_WAIT_MS", 1000)?.try_into()?,
        ),
    }
    .validate()?;
    let keep_alive = match env::var("ZAWERTUN_STATIC_KEEP_ALIVE").as_deref() {
        Err(env::VarError::NotPresent) | Ok("0") => false,
        Ok("1") => true,
        _ => return Err("invalid ZAWERTUN_STATIC_KEEP_ALIVE".into()),
    };
    let mode = match env::var("ZAWERTUN_STATIC_STORAGE_MODE") {
        Err(env::VarError::NotPresent) => "project".to_owned(),
        Ok(value) => value,
        Err(_) => return Err("invalid ZAWERTUN_STATIC_STORAGE_MODE".into()),
    };
    if mode != "project" && mode != "account" {
        return Err("invalid ZAWERTUN_STATIC_STORAGE_MODE".into());
    }
    let auto_reload = match env::var("ZAWERTUN_STATIC_AUTO_RELOAD").as_deref() {
        Err(env::VarError::NotPresent) | Ok("0") => false,
        Ok("1") if mode == "account" => true,
        _ => return Err("invalid ZAWERTUN_STATIC_AUTO_RELOAD (requires account mode)".into()),
    };
    let root = if mode == "account" {
        if env::var_os("ZAWERTUN_STATIC_ALLOW_UNMOUNTED").is_some() {
            return Err("account mode cannot bypass mount validation".into());
        }
        StaticRoot::from_shared_accounts_path(std::path::Path::new(&args[1]), limits)?
    } else {
        let root: File = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&args[1])?;
        match env::var("ZAWERTUN_STATIC_ALLOW_UNMOUNTED").as_deref() {
            Err(env::VarError::NotPresent) => StaticRoot::with_limits(root, true, limits)?,
            Ok("1") => StaticRoot::with_limits(root, false, limits)?,
            _ => return Err("invalid ZAWERTUN_STATIC_ALLOW_UNMOUNTED".into()),
        }
    };
    let mut reload_signal = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup())?;
    // systemd uses SIGTERM for stop/restart; register before exposing the socket.
    let mut terminate_signal =
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    // Arm before the forced refresh, so no mutation can fall between scan and watch.
    let mut watcher = if auto_reload {
        Some(root.watch_shared_accounts()?)
    } else {
        None
    };
    if auto_reload {
        root.reload_shared_accounts().await?;
    }
    let listener = UnixListener::bind(&socket)?; // refuses to replace an existing socket or file
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    let original = std::fs::symlink_metadata(&socket)?;
    let reload_root = root.clone();
    let (reload_shutdown, mut stop_reload) = tokio::sync::watch::channel(false);
    let (control_alive, control_ended) = tokio::sync::oneshot::channel::<()>();
    // One owned loop coalesces signals and metadata notifications; no public scan API.
    let reload_task = tokio::spawn(async move {
        let _alive = control_alive;
        let mut pending = None;
        loop {
            tokio::select! {
                _ = stop_reload.changed() => break,
                signal = reload_signal.recv() => {
                    if signal.is_none() { return Err(std::io::Error::other("reload signal ended")); }
                    if mode == "account" { pending = Some(tokio::time::Instant::now()); }
                }
                event = async {
                    match &mut watcher {
                        Some(watcher) => watcher.changed().await,
                        None => std::future::pending().await,
                    }
                } => {
                    event?; // A lost watch stops the server rather than silently serving stale routes.
                    pending.get_or_insert(tokio::time::Instant::now() + std::time::Duration::from_millis(50));
                }
                _ = async {
                    match pending {
                        Some(deadline) => tokio::time::sleep_until(deadline).await,
                        None => std::future::pending().await,
                    }
                } => {
                    pending = None;
                    match reload_root.reload_shared_accounts().await {
                        Ok(projects) => tracing::info!(projects, "shared static index reloaded"),
                        Err(error) => {
                            if error.kind() == std::io::ErrorKind::WouldBlock {
                                pending = Some(tokio::time::Instant::now() + std::time::Duration::from_secs(1));
                            }
                            tracing::warn!(kind=?error.kind(), "shared static reload refused");
                        }
                    }
                }
            }
        }
        Ok::<(), std::io::Error>(())
    });
    tracing::info!("experimental static server started");
    let result = serve_bounded_with_keepalive(
        listener,
        router(root),
        384,
        std::time::Duration::from_secs(15),
        keep_alive,
        async {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = terminate_signal.recv() => {},
                _ = control_ended => {},
            }
        },
    )
    .await;
    let _ = reload_shutdown.send(true);
    let reload_result = reload_task.await;
    if let Ok(now) = std::fs::symlink_metadata(&socket) {
        if now.file_type().is_socket() && now.dev() == original.dev() && now.ino() == original.ino()
        {
            let _ = std::fs::remove_file(&socket);
        }
    }
    result?;
    reload_result??;
    Ok(())
}
