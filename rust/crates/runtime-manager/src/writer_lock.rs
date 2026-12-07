//! Cooperative single-writer lease for a trusted runtime manager.
//!
//! This lock is advisory: every Docker mutator must use the same lock in the
//! same root-controlled directory. In particular it cannot stop the legacy
//! Node broker, Docker's restart policies, or a Docker administrator that
//! bypasses it. Do not enable mutations on the strength of this lock alone.
use std::{
    ffi::CStr,
    fs::File,
    io,
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::MetadataExt,
    },
};

const NAME: &CStr = c"docker-writer.lock";

/// Held until dropped or the process exits, including abnormal termination.
/// The manager must retain this guard through every in-flight Docker mutation.
pub struct WriterLock {
    _file: File,
    owner_pid: libc::pid_t,
}

impl WriterLock {
    /// Acquire a lease in an already-open, owner-controlled private directory.
    /// The caller must not permit removal or replacement of this directory or
    /// its lock file while any manager is running. Never unlink the lock file.
    pub fn acquire(directory: &File) -> io::Result<Self> {
        let parent = directory.metadata()?;
        let uid = unsafe { libc::geteuid() };
        if !parent.is_dir() || parent.uid() != uid || parent.mode() & 0o077 != 0 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "writer lock directory must be private and owner-controlled",
            ));
        }
        // openat targets the verified directory fd, never follows the lock
        // path as a symlink, and opens special files nonblocking before fstat.
        let fd = unsafe {
            libc::openat(
                directory.as_raw_fd(),
                NAME.as_ptr(),
                libc::O_RDWR
                    | libc::O_CREAT
                    | libc::O_NOFOLLOW
                    | libc::O_NONBLOCK
                    | libc::O_CLOEXEC,
                0o600,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: fd was newly returned by openat; File assumes sole ownership.
        let file = unsafe { File::from_raw_fd(fd) };
        let info = file.metadata()?;
        if !info.is_file() || info.uid() != uid || info.nlink() != 1 || info.mode() & 0o777 != 0o600
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "writer lock must be an owner-only regular file with one link",
            ));
        }
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            return Err(io::Error::last_os_error());
        }
        // Install RAII immediately: validation errors must also explicitly
        // unlock, including while another thread has forked before exec.
        let lease = Self {
            _file: file,
            owner_pid: unsafe { libc::getpid() },
        };
        // Catch path replacement between open and acquisition. Only a trusted
        // directory owner could replace it later; that remains an operator rule.
        let mut current: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe {
            libc::fstatat(
                directory.as_raw_fd(),
                NAME.as_ptr(),
                &mut current,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        if current.st_dev != info.dev() || current.st_ino != info.ino() || current.st_nlink != 1 {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "writer lock was replaced",
            ));
        }
        Ok(lease)
    }
}

impl Drop for WriterLock {
    fn drop(&mut self) {
        // CLOEXEC prevents inheritance AFTER exec, but a concurrent fork can
        // temporarily retain this open file description. Closing only our File
        // would leave its flock held by that unrelated child. Last legitimate
        // owner drop explicitly unlocks; controller Arc guards retain this
        // object until accepted operations complete. A process crash still
        // requires independent daemon/session quiescence before recovery.
        // A forked child's copied Rust object is not the owning process and
        // must never explicitly unlock its still-live parent's lease.
        if unsafe { libc::getpid() } == self.owner_pid {
            unsafe {
                libc::flock(self._file.as_raw_fd(), libc::LOCK_UN);
            }
        }
    }
}
