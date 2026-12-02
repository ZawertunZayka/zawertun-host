//! Isolated experimental process. This does not replace the privileged broker.
use std::{
    env,
    fs::{File, OpenOptions},
    os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::PathBuf,
};
use tokio::net::UnixListener;
use zawertun_static_service::{listener::serve_bounded, router, StaticRoot};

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
    let root = match env::var("ZAWERTUN_STATIC_ALLOW_UNMOUNTED").as_deref() {
        Err(env::VarError::NotPresent) => StaticRoot::from_mounted_directory(root)?,
        Ok("1") => StaticRoot::from_directory(root)?,
        _ => return Err("invalid ZAWERTUN_STATIC_ALLOW_UNMOUNTED".into()),
    };
    let listener = UnixListener::bind(&socket)?; // refuses to replace an existing socket or file
    std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600))?;
    let original = std::fs::symlink_metadata(&socket)?;
    tracing::info!("experimental static server started");
    let result = serve_bounded(
        listener,
        router(root),
        384,
        std::time::Duration::from_secs(15),
        async {
            let _ = tokio::signal::ctrl_c().await;
        },
    )
    .await;
    if let Ok(now) = std::fs::symlink_metadata(&socket) {
        if now.file_type().is_socket() && now.dev() == original.dev() && now.ino() == original.ino()
        {
            let _ = std::fs::remove_file(&socket);
        }
    }
    result?;
    Ok(())
}
