//! Isolated experimental process. This does not replace the privileged broker.
use std::{
    env,
    fs::{File, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::PathBuf,
};
use tokio::net::UnixListener;
use zawertun_static_service::{router, StaticRoot};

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
    let root: File = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(&args[1])?;
    let root = StaticRoot::from_directory(root)?;
    let listener = UnixListener::bind(&socket)?; // refuses to replace an existing socket or file
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    tracing::info!("experimental static server started");
    let result = axum::serve(listener, router(root))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await;
    let _ = std::fs::remove_file(&socket);
    result?;
    Ok(())
}
