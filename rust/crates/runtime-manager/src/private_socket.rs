//! Linux filesystem sockets in a service-owned, exclusive directory.
//! The caller keeps the guard until the listener has drained.
use std::{
    fs::{self, File, OpenOptions, Permissions},
    io,
    os::{
        fd::AsRawFd,
        unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
};
use tokio::net::UnixListener;

pub struct PrivateSocket {
    path: PathBuf,
    // Pin the filesystem inode across listener shutdown and pathname reuse.
    pin: File,
}

impl PrivateSocket {
    pub fn bind(path: &Path) -> io::Result<(UnixListener, Self)> {
        let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let dir = fs::symlink_metadata(parent)?;
        let uid = unsafe { libc::geteuid() };
        if !dir.is_dir()
            || dir.uid() != uid
            || dir.mode() & 0o7777 != 0o700
            || parent.canonicalize()? != parent
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let listener = UnixListener::bind(path)?;
        let pin = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_PATH | libc::O_NOFOLLOW)
            .open(path)?;
        let info = pin.metadata()?;
        if !info.file_type().is_socket() || info.uid() != uid || info.nlink() != 1 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let guard = Self {
            path: path.to_owned(),
            pin,
        };
        // Change only the pinned inode. Never chmod a substituted pathname.
        fs::set_permissions(
            format!("/proc/self/fd/{}", guard.pin.as_raw_fd()),
            Permissions::from_mode(0o600),
        )?;
        if !guard.matches()? || guard.pin.metadata()?.mode() & 0o7777 != 0o600 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok((listener, guard))
    }

    fn matches(&self) -> io::Result<bool> {
        let current = fs::symlink_metadata(&self.path)?;
        let original = self.pin.metadata()?;
        Ok(current.file_type().is_socket()
            && current.dev() == original.dev()
            && current.ino() == original.ino()
            && current.nlink() == 1)
    }

    pub fn remove(&self) -> io::Result<()> {
        if !self.matches()? {
            return Err(io::ErrorKind::InvalidData.into());
        }
        fs::remove_file(&self.path)
    }
}

impl Drop for PrivateSocket {
    fn drop(&mut self) {
        let _ = self.remove();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[tokio::test]
    async fn private_listener_cleans_only_its_original_inode() {
        let dir = tempfile::tempdir().unwrap();
        fs::set_permissions(dir.path(), Permissions::from_mode(0o700)).unwrap();
        let path = dir.path().join("http.sock");
        let (listener, guard) = PrivateSocket::bind(&path).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o7777, 0o600);
        assert!(PrivateSocket::bind(&path).is_err());
        drop(listener);
        fs::remove_file(&path).unwrap();
        let (new_listener, new_guard) = PrivateSocket::bind(&path).unwrap();
        assert!(guard.remove().is_err());
        drop(guard);
        assert!(path.exists());
        drop(new_listener);
        drop(new_guard);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn refuses_shared_directory_and_preserves_substituted_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("terminal.sock");
        fs::set_permissions(dir.path(), Permissions::from_mode(0o750)).unwrap();
        assert!(PrivateSocket::bind(&path).is_err());
        assert!(!path.exists());
        fs::set_permissions(dir.path(), Permissions::from_mode(0o700)).unwrap();
        let (_listener, guard) = PrivateSocket::bind(&path).unwrap();
        fs::remove_file(&path).unwrap();
        symlink("untouched", &path).unwrap();
        drop(guard);
        assert!(path.is_symlink());
    }
}
