//! Durable fail-closed marker independent of the cooperative kernel writer lock.
//!
//! Process death releases flock, not this marker. An existing marker is never
//! parsed, overwritten, adopted or automatically removed, even after an error.
//! This is not host attestation or proof that Docker/consumer work has ended.
use std::{
    ffi::CStr,
    fs::File,
    io::{self, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::{FileExt, MetadataExt},
    },
};

const NAME: &CStr = c"runtime-recovery.required";
const MARKER: &[u8] = b"ZAWERTUN_RUNTIME_RECOVERY_REQUIRED_V1\n";

pub struct CrashFence {
    file: File,
    directory: File,
    directory_device: u64,
    directory_inode: u64,
    device: u64,
    inode: u64,
    owner_pid: libc::pid_t,
}
fn rejected() -> io::Error {
    io::Error::from(io::ErrorKind::PermissionDenied)
}
fn operation_failed() -> io::Error {
    io::Error::other("runtime recovery marker operation failed")
}
fn private_directory(file: &File) -> io::Result<std::fs::Metadata> {
    let metadata = file.metadata().map_err(|_| operation_failed())?;
    if !metadata.is_dir()
        || metadata.uid() != unsafe { libc::geteuid() }
        || metadata.mode() & 0o7777 != 0o700
        || metadata.nlink() == 0
    {
        return Err(rejected());
    }
    Ok(metadata)
}
fn private_marker(metadata: &std::fs::Metadata) -> bool {
    metadata.is_file()
        && metadata.uid() == unsafe { libc::geteuid() }
        && metadata.nlink() == 1
        && metadata.mode() & 0o7777 == 0o600
}
/// A restarted process may verify a fence without acquiring the right
/// to remove it. Hold the writer lock for the entire inspection.
pub struct RecoveryWitness(CrashFence);
impl RecoveryWitness {
    pub fn open(directory: &File) -> io::Result<Self> {
        let parent = private_directory(directory)?;
        let retained = directory.try_clone().map_err(|_| operation_failed())?;
        let fd = unsafe {
            libc::openat(
                retained.as_raw_fd(),
                NAME.as_ptr(),
                libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err(rejected());
        }
        // SAFETY: this fresh descriptor belongs exclusively to file.
        let file = unsafe { File::from_raw_fd(fd) };
        let info = file.metadata().map_err(|_| operation_failed())?;
        let witness = Self(CrashFence {
            file,
            directory: retained,
            directory_device: parent.dev(),
            directory_inode: parent.ino(),
            device: info.dev(),
            inode: info.ino(),
            owner_pid: unsafe { libc::getpid() },
        });
        witness.revalidate()?;
        Ok(witness)
    }
    pub fn revalidate(&self) -> io::Result<()> {
        self.0.validate_identity()
    }
}
impl CrashFence {
    /// Call only while retaining the sole-writer lease. The directory must
    /// remain owner-controlled: no other writer may rename/unlink its resources.
    /// The caller must retain this marker across every in-flight operation.
    /// Creation or durability failure leaves any created marker in place.
    pub fn begin(directory: &File) -> io::Result<Self> {
        let parent = private_directory(directory)?;
        let retained = directory.try_clone().map_err(|_| operation_failed())?;
        let cloned = private_directory(&retained)?;
        if parent.dev() != cloned.dev() || parent.ino() != cloned.ino() {
            return Err(rejected());
        }
        let fd = unsafe {
            libc::openat(
                retained.as_raw_fd(),
                NAME.as_ptr(),
                libc::O_RDWR
                    | libc::O_CREAT
                    | libc::O_EXCL
                    | libc::O_NOFOLLOW
                    | libc::O_CLOEXEC
                    | libc::O_NONBLOCK,
                0o600,
            )
        };
        if fd < 0 {
            return Err(
                if io::Error::last_os_error().kind() == io::ErrorKind::AlreadyExists {
                    io::Error::from(io::ErrorKind::AlreadyExists)
                } else {
                    operation_failed()
                },
            );
        }
        // SAFETY: openat returned a new descriptor owned only by this File.
        let mut file = unsafe { File::from_raw_fd(fd) };
        let info = file.metadata().map_err(|_| operation_failed())?;
        if !private_marker(&info) {
            return Err(rejected());
        }
        file.write_all(MARKER).map_err(|_| operation_failed())?;
        file.sync_all().map_err(|_| operation_failed())?;
        retained.sync_all().map_err(|_| operation_failed())?;
        let fence = Self {
            file,
            directory: retained,
            directory_device: parent.dev(),
            directory_inode: parent.ino(),
            device: info.dev(),
            inode: info.ino(),
            owner_pid: unsafe { libc::getpid() },
        };
        fence.validate_identity()?;
        Ok(fence)
    }
    fn validate_identity(&self) -> io::Result<()> {
        let parent = private_directory(&self.directory)?;
        if parent.dev() != self.directory_device || parent.ino() != self.directory_inode {
            return Err(rejected());
        }
        let original = self.file.metadata().map_err(|_| operation_failed())?;
        if !private_marker(&original)
            || original.dev() != self.device
            || original.ino() != self.inode
            || original.len() != MARKER.len() as u64
        {
            return Err(rejected());
        }
        let mut bytes = [0; MARKER.len()];
        self.file
            .read_exact_at(&mut bytes, 0)
            .map_err(|_| rejected())?;
        if bytes != MARKER {
            return Err(rejected());
        }
        let mut current: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe {
            libc::fstatat(
                self.directory.as_raw_fd(),
                NAME.as_ptr(),
                &mut current,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } != 0
        {
            return Err(operation_failed());
        }
        if current.st_dev != self.device
            || current.st_ino != self.inode
            || current.st_mode & libc::S_IFMT != libc::S_IFREG
            || current.st_mode & 0o7777 != 0o600
            || current.st_uid != unsafe { libc::geteuid() }
            || current.st_nlink != 1
            || current.st_size != MARKER.len() as i64
        {
            return Err(rejected());
        }
        Ok(())
    }
    /// The caller MUST still hold sole-writer ownership and independently prove
    /// that all runtime, HTTP/SFTP/terminal/build/background and consumer work is
    /// quiescent. This method checks marker identity, not those external facts.
    /// Keep the private directory stable throughout validation and unlink.
    /// No Drop path clears a marker. A failed fsync after unlink is an uncertain
    /// durability outcome and MUST prevent releasing recovery to another writer.
    pub fn clear_after_quiescence(self) -> io::Result<()> {
        // Deliberately allocation-free before rejecting an inherited fork copy.
        if unsafe { libc::getpid() } != self.owner_pid {
            return Err(rejected());
        }
        self.validate_identity()?;
        if unsafe { libc::unlinkat(self.directory.as_raw_fd(), NAME.as_ptr(), 0) } != 0 {
            return Err(operation_failed());
        }
        self.directory.sync_all().map_err(|_| operation_failed())
    }
}
