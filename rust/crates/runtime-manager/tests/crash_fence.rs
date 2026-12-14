//! Real local filesystem/process tests; no Docker, database or production data.
use std::{
    ffi::CString,
    fs::{self, File},
    io::{BufRead, BufReader},
    os::{
        fd::AsRawFd,
        unix::fs::{symlink, FileTypeExt, PermissionsExt},
    },
    process::{Command, Stdio},
    time::Duration,
};
use tempfile::tempdir;
use zawertun_runtime_inspector::{crash_fence::CrashFence, writer_lock::WriterLock};
const NAME: &str = "runtime-recovery.required";
fn directory() -> tempfile::TempDir {
    let root = tempdir().unwrap();
    fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
    root
}
#[test]
fn crash_fence_child_process() {
    let Some(path) = std::env::var_os("ZH_TEST_CRASH_FENCE_DIR") else {
        return;
    };
    let directory = File::open(path).unwrap();
    let _writer = WriterLock::acquire(&directory).unwrap();
    let _fence = CrashFence::begin(&directory).unwrap();
    println!("CRASH_FENCE_DURABLE");
    std::thread::sleep(Duration::from_secs(30));
}
#[test]
fn process_kill_releases_writer_but_never_clears_durable_recovery_fence() {
    let root = directory();
    let directory = File::open(root.path()).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "crash_fence_child_process", "--nocapture"])
        .env("ZH_TEST_CRASH_FENCE_DIR", root.path())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut ready = false;
    for line in BufReader::new(child.stdout.take().unwrap()).lines() {
        if line.unwrap().contains("CRASH_FENCE_DURABLE") {
            ready = true;
            break;
        }
    }
    if !ready {
        let _ = child.kill();
        let _ = child.wait();
        panic!("child did not create durable marker");
    }
    assert!(WriterLock::acquire(&directory).is_err());
    child.kill().unwrap();
    child.wait().unwrap();
    let _writer = WriterLock::acquire(&directory).unwrap();
    assert!(CrashFence::begin(&directory).is_err());
    assert_eq!(
        fs::read(root.path().join(NAME)).unwrap(),
        b"ZAWERTUN_RUNTIME_RECOVERY_REQUIRED_V1\n"
    );
}
#[test]
fn explicit_clear_allows_next_admission_but_plain_drop_never_does() {
    let root = directory();
    let directory = File::open(root.path()).unwrap();
    let _writer = WriterLock::acquire(&directory).unwrap();
    let fence = CrashFence::begin(&directory).unwrap();
    assert_eq!(
        fs::metadata(root.path().join(NAME))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777,
        0o600
    );
    assert!(CrashFence::begin(&directory).is_err());
    fence.clear_after_quiescence().unwrap();
    assert!(!root.path().join(NAME).exists());
    let fence = CrashFence::begin(&directory).unwrap();
    drop(fence);
    assert!(root.path().join(NAME).exists());
    assert!(CrashFence::begin(&directory).is_err());
}
#[test]
fn existing_symlink_hardlink_regular_or_special_marker_is_never_overwritten() {
    let root = directory();
    let directory = File::open(root.path()).unwrap();
    let path = root.path().join(NAME);
    let outside = tempdir().unwrap();
    let secret = outside.path().join("keep");
    fs::write(&secret, b"preserve").unwrap();
    symlink(&secret, &path).unwrap();
    assert!(CrashFence::begin(&directory).is_err());
    assert_eq!(fs::read(&secret).unwrap(), b"preserve");
    fs::remove_file(&path).unwrap();
    fs::hard_link(&secret, &path).unwrap();
    assert!(CrashFence::begin(&directory).is_err());
    assert_eq!(fs::read(&secret).unwrap(), b"preserve");
    fs::remove_file(&path).unwrap();
    fs::write(&path, b"unknown-version").unwrap();
    assert!(CrashFence::begin(&directory).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"unknown-version");
    fs::remove_file(&path).unwrap();
    let fifo = CString::new(path.as_os_str().as_encoded_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    assert!(CrashFence::begin(&directory).is_err());
    assert!(fs::symlink_metadata(&path).unwrap().file_type().is_fifo());
}
#[test]
fn clear_rejects_replaced_inode_hardlink_and_changed_permissions() {
    for variant in [
        "replacement",
        "hardlink",
        "permissions",
        "directory-permissions",
    ] {
        let root = directory();
        let directory = File::open(root.path()).unwrap();
        let fence = CrashFence::begin(&directory).unwrap();
        let marker = root.path().join(NAME);
        match variant {
            "replacement" => {
                fs::rename(&marker, root.path().join("retained-original")).unwrap();
                fs::write(&marker, b"replacement").unwrap();
                fs::set_permissions(&marker, fs::Permissions::from_mode(0o600)).unwrap();
            }
            "hardlink" => {
                fs::hard_link(&marker, root.path().join("alias")).unwrap();
            }
            "permissions" => {
                fs::set_permissions(&marker, fs::Permissions::from_mode(0o644)).unwrap()
            }
            "directory-permissions" => {
                fs::set_permissions(root.path(), fs::Permissions::from_mode(0o755)).unwrap()
            }
            _ => unreachable!(),
        }
        assert!(fence.clear_after_quiescence().is_err(), "{variant}");
        assert!(marker.exists(), "{variant}");
        if variant == "replacement" {
            assert_eq!(fs::read(marker).unwrap(), b"replacement");
        }
    }
}
#[test]
fn creation_rejects_non_directory_or_non_private_directory() {
    let root = directory();
    let directory = File::open(root.path()).unwrap();
    fs::set_permissions(root.path(), fs::Permissions::from_mode(0o755)).unwrap();
    assert!(CrashFence::begin(&directory).is_err());
    assert!(!root.path().join(NAME).exists());
    let file = root.path().join("ordinary");
    fs::write(&file, b"preserve").unwrap();
    assert!(CrashFence::begin(&File::open(file).unwrap()).is_err());
}
#[test]
fn inherited_fork_copy_cannot_clear_parent_marker() {
    let root = directory();
    let directory = File::open(root.path()).unwrap();
    let fence = CrashFence::begin(&directory).unwrap();
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0);
    if pid == 0 {
        // Early owner-PID rejection performs getpid, allocation-free error
        // construction and closing child-only descriptors. No Rust locks,
        // allocation, formatting or parent destructor state is used after fork.
        let rejected = fence.clear_after_quiescence().is_err();
        unsafe { libc::_exit(if rejected { 0 } else { 31 }) };
    }
    let mut status = 0;
    loop {
        let result = unsafe { libc::waitpid(pid, &mut status, 0) };
        if result == pid {
            break;
        }
        assert!(
            result < 0 && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted
        );
    }
    assert!(libc::WIFEXITED(status));
    assert_eq!(libc::WEXITSTATUS(status), 0);
    assert!(root.path().join(NAME).exists());
    fence.clear_after_quiescence().unwrap();
    assert!(!root.path().join(NAME).exists());
    // Keep AsRawFd import useful: a successfully cleared fence did not consume
    // or close the caller's independent directory descriptor.
    assert!(unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_GETFD) } >= 0);
}

#[test]
fn recovery_observes_only_an_intact_marker_and_cannot_clear_it() {
    use zawertun_runtime_inspector::crash_fence::RecoveryWitness;
    let root = directory();
    let dir = File::open(root.path()).unwrap();
    let _writer = WriterLock::acquire(&dir).unwrap();
    let path = root.path().join(NAME);
    assert!(RecoveryWitness::open(&dir).is_err());
    let fence = CrashFence::begin(&dir).unwrap();
    let observed = RecoveryWitness::open(&dir).unwrap();
    let bytes = fs::read(&path).unwrap();
    fs::write(&path, vec![0; bytes.len()]).unwrap();
    assert!(observed.revalidate().is_err());
    assert!(RecoveryWitness::open(&dir).is_err());
    assert!(fence.clear_after_quiescence().is_err());
    fs::write(&path, bytes).unwrap();
    observed.revalidate().unwrap();
    let old = root.path().join("previous");
    fs::rename(&path, &old).unwrap();
    symlink(&old, &path).unwrap();
    assert!(RecoveryWitness::open(&dir).is_err());
    assert!(observed.revalidate().is_err());
    fs::remove_file(&path).unwrap();
    let replacement = CrashFence::begin(&dir).unwrap();
    assert!(observed.revalidate().is_err());
    drop(replacement);
    drop(RecoveryWitness::open(&dir).unwrap());
    assert!(CrashFence::begin(&dir).is_err());
}
