//! Experimental Unix socket only; read-only project inspection, not runtime broker.
use bollard::{Docker, API_DEFAULT_VERSION};
use std::{
    env,
    os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt},
    path::PathBuf,
};
use tokio::net::UnixListener;
use zawertun_runtime_inspector::{router, Inspector};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if env::var("ZAWERTUN_EXPERIMENTAL_RUNTIME").as_deref() != Ok("1") {
        return Err("set ZAWERTUN_EXPERIMENTAL_RUNTIME=1 for the isolated experiment".into());
    }
    let args: Vec<_> = env::args_os().collect();
    if args.len() != 3 {
        return Err("usage: zawertun-runtime-inspector DOCKER_SOCKET PRIVATE_SOCKET".into());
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
    let docker = Docker::connect_with_unix(docker_path, 5, API_DEFAULT_VERSION)?;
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
