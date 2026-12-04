//! Read-only, fd-relative access to files in a trusted, already mounted project root.
//!
//! This crate deliberately does not mount filesystems, authenticate callers, or
//! replace the production storage broker. Callers must select the correct root.
#![cfg(target_os = "linux")]

use std::ffi::CString;
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd};
use std::os::unix::fs::MetadataExt;

pub const MAX_STATIC_BYTES: u64 = 20 * 1024 * 1024;
const MAX_PATH_BYTES: usize = 1024;
const RESOLVE_NO_XDEV: u64 = 0x01;
const RESOLVE_NO_MAGICLINKS: u64 = 0x02;
const RESOLVE_NO_SYMLINKS: u64 = 0x04;
const RESOLVE_BENEATH: u64 = 0x08;

#[repr(C)]
struct OpenHow {
    flags: u64,
    mode: u64,
    resolve: u64,
}

/// The opened inode and its size at validation time.
///
/// Callers must restrict the response to `size` bytes, because another process
/// may grow the inode after the open. Do not reopen it by path.
pub struct StaticFile {
    pub file: File,
    pub size: u64,
}

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "invalid static file path")
}

fn validate(path: &str) -> io::Result<&str> {
    if path.len() > MAX_PATH_BYTES
        || path.starts_with('/')
        || path.contains('\\')
        || path.contains('\0')
    {
        return Err(invalid());
    }
    let path = path.strip_suffix('/').unwrap_or(path);
    if !path.is_empty()
        && path
            .split('/')
            .any(|part| part.is_empty() || part.starts_with('.'))
    {
        return Err(invalid());
    }
    Ok(path)
}

fn open_beneath(root: BorrowedFd<'_>, relative: &str) -> io::Result<File> {
    let path = CString::new(relative).map_err(|_| invalid())?;
    let how = OpenHow {
        flags: (libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK) as u64,
        mode: 0,
        resolve: RESOLVE_BENEATH | RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS | RESOLVE_NO_XDEV,
    };
    // openat2 performs the full lookup beneath the trusted directory in the
    // kernel. It fails closed if the kernel lacks openat2, including on races.
    let fd = unsafe {
        libc::syscall(
            libc::SYS_openat2,
            root.as_raw_fd(),
            path.as_ptr(),
            &how as *const OpenHow,
            std::mem::size_of::<OpenHow>(),
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // The syscall returns a newly owned descriptor on success.
    Ok(unsafe { File::from_raw_fd(fd as i32) })
}

/// Open one public static file relative to an already trusted root directory.
///
/// `relative_path` must be decoded exactly once by the caller and must not
/// start with `/`. Empty paths and directories resolve to `index.html`.
pub fn open_static(root: BorrowedFd<'_>, relative_path: &str) -> io::Result<StaticFile> {
    let path = validate(relative_path)?;
    let target = if path.is_empty() { "index.html" } else { path };
    let mut file = open_beneath(root, target)?;
    let mut metadata = file.metadata()?;
    if metadata.is_dir() {
        let index = format!("{target}/index.html");
        if index.len() > MAX_PATH_BYTES {
            return Err(invalid());
        }
        file = open_beneath(root, &index)?;
        metadata = file.metadata()?;
    } else if relative_path.ends_with('/') && !relative_path.is_empty() {
        // A trailing slash requires a directory, matching normal URL semantics.
        return Err(io::Error::new(io::ErrorKind::NotFound, "not a directory"));
    }
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > MAX_STATIC_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "static file unavailable",
        ));
    }
    Ok(StaticFile {
        file,
        size: metadata.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Read;
    use std::os::fd::AsFd;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "zh-static-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
        fn root(&self) -> File {
            File::open(&self.0).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }
    fn read(root: &File, path: &str) -> io::Result<String> {
        let mut opened = open_static(root.as_fd(), path)?;
        let mut content = String::new();
        opened.file.read_to_string(&mut content)?;
        Ok(content)
    }

    #[test]
    fn opens_root_and_nested_files_and_directory_indexes() {
        let f = Fixture::new();
        fs::write(f.0.join("index.html"), b"root").unwrap();
        fs::create_dir_all(f.0.join("assets/css")).unwrap();
        fs::write(f.0.join("assets/css/site.css"), b"body{}").unwrap();
        fs::write(f.0.join("assets/index.html"), b"assets").unwrap();
        let root = f.root();
        assert_eq!(read(&root, "").unwrap(), "root");
        assert_eq!(read(&root, "assets/css/site.css").unwrap(), "body{}");
        assert_eq!(read(&root, "assets").unwrap(), "assets");
        assert_eq!(read(&root, "assets/").unwrap(), "assets");
        assert!(read(&root, "index.html/").is_err());
    }

    #[test]
    fn rejects_traversal_hidden_and_invalid_names() {
        let f = Fixture::new();
        fs::write(f.0.join(".env"), "secret").unwrap();
        let root = f.root();
        for path in [
            "../outside",
            "a/../outside",
            "./index.html",
            "/etc/passwd",
            "a//b",
            "a\\b",
            "a\0b",
            ".env",
            "a/.secret",
            "//",
        ] {
            assert!(
                open_static(root.as_fd(), path).is_err(),
                "accepted {path:?}"
            );
        }
        assert!(open_static(root.as_fd(), &"a".repeat(MAX_PATH_BYTES + 1)).is_err());
    }

    #[test]
    fn rejects_symlinks_hardlinks_and_oversized_files() {
        let f = Fixture::new();
        fs::write(f.0.join("original"), "private").unwrap();
        fs::hard_link(f.0.join("original"), f.0.join("hard")).unwrap();
        symlink("/etc/passwd", f.0.join("link")).unwrap();
        symlink("/etc", f.0.join("dirlink")).unwrap();
        let big = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(f.0.join("big"))
            .unwrap();
        big.set_len(MAX_STATIC_BYTES + 1).unwrap();
        let root = f.root();
        for path in ["original", "hard", "link", "dirlink/passwd", "big"] {
            assert!(
                open_static(root.as_fd(), path).is_err(),
                "accepted {path:?}"
            );
        }
    }

    #[test]
    fn open_descriptor_still_points_to_original_after_rename() {
        let f = Fixture::new();
        fs::write(f.0.join("file"), "original").unwrap();
        let root = f.root();
        let mut opened = open_static(root.as_fd(), "file").unwrap();
        fs::rename(f.0.join("file"), f.0.join("old")).unwrap();
        symlink("/etc/passwd", f.0.join("file")).unwrap();
        let mut content = String::new();
        opened.file.read_to_string(&mut content).unwrap();
        assert_eq!(content, "original");
        assert!(open_static(root.as_fd(), "file").is_err());
    }

    #[test]
    fn concurrent_rename_and_symlink_swap_never_exposes_outside_data() {
        let f = Fixture::new();
        let site = f.0.join("site");
        fs::create_dir(&site).unwrap();
        fs::write(f.0.join("secret"), "private").unwrap();
        fs::write(site.join("file"), "public").unwrap();
        let root = File::open(&site).unwrap();
        let secret = f.0.join("secret");
        let worker = std::thread::spawn(move || {
            for i in 0..1000 {
                let next = site.join("next");
                if i % 2 == 0 {
                    symlink(&secret, &next).unwrap();
                } else {
                    fs::write(&next, "public").unwrap();
                }
                fs::rename(next, site.join("file")).unwrap();
            }
        });
        for _ in 0..1000 {
            if let Ok(content) = read(&root, "file") {
                assert_eq!(content, "public");
            }
        }
        worker.join().unwrap();
    }

    #[test]
    fn concurrent_parent_directory_swap_cannot_escape_root() {
        let f = Fixture::new();
        let site = f.0.join("site");
        let outside = f.0.join("outside");
        fs::create_dir(&site).unwrap();
        fs::create_dir(site.join("dir")).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(site.join("dir/index.html"), "public").unwrap();
        fs::write(outside.join("index.html"), "private").unwrap();
        let root = File::open(&site).unwrap();
        let worker = std::thread::spawn(move || {
            for _ in 0..300 {
                fs::rename(site.join("dir"), site.join("tmp")).unwrap();
                symlink(&outside, site.join("dir")).unwrap();
                fs::remove_file(site.join("dir")).unwrap();
                fs::rename(site.join("tmp"), site.join("dir")).unwrap();
            }
        });
        for _ in 0..1000 {
            if let Ok(content) = read(&root, "dir/index.html") {
                assert_eq!(content, "public");
            }
        }
        worker.join().unwrap();
    }

    #[test]
    fn rejects_special_files_without_blocking() {
        let f = Fixture::new();
        let path = CString::new(f.0.join("fifo").as_os_str().as_encoded_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o600) }, 0);
        assert!(open_static(f.root().as_fd(), "fifo").is_err());
    }
}
