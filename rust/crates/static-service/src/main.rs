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
    let listener = UnixListener::bind(&socket)?; // refuses to replace an existing socket or file
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    let original = std::fs::symlink_metadata(&socket)?;
    let reload_root = root.clone();
    let (reload_shutdown, mut stop_reload) = tokio::sync::watch::channel(false);
    // One owned loop coalesces OS signals; no public request can cause a scan.
    let reload_task = tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                _ = stop_reload.changed() => break,
                signal = reload_signal.recv() => {
                    if signal.is_none() { break; }
                    if mode != "account" { continue; }
                    match reload_root.reload_shared_accounts().await {
                        Ok(projects) => tracing::info!(projects, "shared static index reloaded"),
                        Err(error) => tracing::warn!(kind=?error.kind(), "shared static reload refused"),
                    }
                }
            }
        }
    });
    tracing::info!("experimental static server started");
    let result = serve_bounded_with_keepalive(
        listener,
        router(root),
        384,
        std::time::Duration::from_secs(15),
        keep_alive,
        async {
            let _ = tokio::signal::ctrl_c().await;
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
    reload_result?;
    Ok(())
}
