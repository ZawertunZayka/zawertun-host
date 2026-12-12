//! Trusted directory notifications only. Public requests cannot request a scan.
use std::{
    ffi::CString,
    fs::File,
    io,
    os::fd::{AsRawFd, FromRawFd},
};
use tokio::io::unix::AsyncFd;

pub struct MetadataWatcher {
    events: AsyncFd<File>,
    // Pin the watched directory, including across descriptor reuse.
    _directory: File,
    watch: i32,
}
impl MetadataWatcher {
    pub(crate) fn new(directory: File) -> io::Result<Self> {
        let descriptor = unsafe { libc::inotify_init1(libc::IN_NONBLOCK | libc::IN_CLOEXEC) };
        if descriptor < 0 {
            return Err(io::Error::last_os_error());
        }
        let events = unsafe { File::from_raw_fd(descriptor) };
        let path = CString::new(format!("/proc/self/fd/{}", directory.as_raw_fd())).unwrap();
        let mask = libc::IN_CLOSE_WRITE
            | libc::IN_MOVED_TO
            | libc::IN_MOVED_FROM
            | libc::IN_CREATE
            | libc::IN_DELETE
            | libc::IN_ATTRIB
            | libc::IN_DELETE_SELF
            | libc::IN_MOVE_SELF
            | libc::IN_ONLYDIR;
        let watch = unsafe { libc::inotify_add_watch(events.as_raw_fd(), path.as_ptr(), mask) };
        if watch < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            // SAFETY: File owns this descriptor exclusively and never changes it.
            events: unsafe { AsyncFd::register(events) }.map_err(io::Error::from)?,
            _directory: directory,
            watch,
        })
    }
    pub async fn changed(&mut self) -> io::Result<()> {
        loop {
            let mut ready = self.events.readable().await?;
            let mut bytes = [0u8; 16384];
            match ready.try_io(|inner| {
                let size = unsafe {
                    libc::read(inner.as_raw_fd(), bytes.as_mut_ptr().cast(), bytes.len())
                };
                if size < 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(size as usize)
                }
            }) {
                Err(_) => continue,
                Ok(result) => return parse(&bytes[..result?], self.watch),
            }
        }
    }
}
fn parse(mut bytes: &[u8], watch: i32) -> io::Result<()> {
    if bytes.is_empty() {
        return Err(io::Error::other("metadata watch ended"));
    }
    while !bytes.is_empty() {
        if bytes.len() < 16 {
            return Err(io::Error::other("invalid watch event"));
        }
        let wd = i32::from_ne_bytes(bytes[..4].try_into().unwrap());
        let mask = u32::from_ne_bytes(bytes[4..8].try_into().unwrap());
        let length = u32::from_ne_bytes(bytes[12..16].try_into().unwrap()) as usize;
        if length > bytes.len() - 16 || (wd != watch && mask & libc::IN_Q_OVERFLOW == 0) {
            return Err(io::Error::other("invalid watch event"));
        }
        if mask & (libc::IN_IGNORED | libc::IN_DELETE_SELF | libc::IN_MOVE_SELF | libc::IN_UNMOUNT)
            != 0
        {
            return Err(io::Error::other("metadata watch lost"));
        }
        bytes = &bytes[16 + length..];
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn observes_atomic_replace_without_observing_reads() {
        let directory = tempfile::tempdir().unwrap();
        let mut watcher = MetadataWatcher::new(File::open(directory.path()).unwrap()).unwrap();
        std::fs::write(directory.path().join("temporary"), b"ready").unwrap();
        std::fs::rename(
            directory.path().join("temporary"),
            directory.path().join("owner.json"),
        )
        .unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(1), watcher.changed())
            .await
            .unwrap()
            .unwrap();
        // Drain notifications, then normal index reads must not generate another reload.
        while tokio::time::timeout(std::time::Duration::from_millis(10), watcher.changed())
            .await
            .is_ok()
        {}
        std::fs::read(directory.path().join("owner.json")).unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(30), watcher.changed())
                .await
                .is_err()
        );
    }
    #[tokio::test]
    async fn moved_directory_fails_closed() {
        let parent = tempfile::tempdir().unwrap();
        let path = parent.path().join("metadata");
        std::fs::create_dir(&path).unwrap();
        let mut watcher = MetadataWatcher::new(File::open(&path).unwrap()).unwrap();
        std::fs::rename(&path, parent.path().join("moved")).unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(1), watcher.changed())
                .await
                .unwrap()
                .is_err()
        );
    }
    #[test]
    fn rejects_truncated_and_lost_events_but_rescans_overflow() {
        assert!(parse(&[0; 15], 1).is_err());
        let mut event = [0u8; 16];
        event[..4].copy_from_slice(&1i32.to_ne_bytes());
        event[12..].copy_from_slice(&20u32.to_ne_bytes());
        assert!(parse(&event, 1).is_err());
        event[12..].fill(0);
        event[4..8].copy_from_slice(&libc::IN_IGNORED.to_ne_bytes());
        assert!(parse(&event, 1).is_err());
        event[..4].copy_from_slice(&(-1i32).to_ne_bytes());
        event[4..8].copy_from_slice(&libc::IN_Q_OVERFLOW.to_ne_bytes());
        assert!(parse(&event, 1).is_ok());
    }
}
