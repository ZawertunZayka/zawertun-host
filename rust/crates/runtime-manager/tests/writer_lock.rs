use std::{
    fs::{self, File},
    io::{BufRead, BufReader},
    os::unix::fs::{symlink, PermissionsExt},
    process::{Command, Stdio},
    time::Duration,
};
use tempfile::tempdir;
use zawertun_runtime_inspector::writer_lock::WriterLock;

// Executed by the same test binary as a separate process. Normal test runs
// skip this helper unless the parent supplies a private fixture directory.
#[test]
fn writer_lock_child_process() {
    let Some(path) = std::env::var_os("ZH_TEST_WRITER_LOCK_DIR") else {
        return;
    };
    let dir = File::open(path).unwrap();
    match WriterLock::acquire(&dir) {
        Ok(_lock) => {
            if std::env::var_os("ZH_TEST_WRITER_LOCK_HOLD").is_some() {
                println!("WRITER_LOCK_READY");
                std::thread::sleep(Duration::from_secs(30));
            }
            std::process::exit(0);
        }
        Err(_) => std::process::exit(29),
    }
}

fn command(path: &std::path::Path) -> Command {
    let mut cmd = Command::new(std::env::current_exe().unwrap());
    cmd.args(["--exact", "writer_lock_child_process", "--nocapture"])
        .env("ZH_TEST_WRITER_LOCK_DIR", path)
        .stderr(Stdio::null());
    cmd
}

#[test]
fn lock_excludes_other_processes_and_releases_after_drop() {
    let tmp = tempdir().unwrap();
    fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let dir = File::open(tmp.path()).unwrap();
    let first = WriterLock::acquire(&dir).unwrap();
    assert_eq!(command(tmp.path()).status().unwrap().code(), Some(29));
    drop(first);
    assert_eq!(command(tmp.path()).status().unwrap().code(), Some(0));
    assert!(WriterLock::acquire(&dir).is_ok());
}

#[test]
fn process_crash_releases_the_kernel_lock() {
    let tmp = tempdir().unwrap();
    fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let dir = File::open(tmp.path()).unwrap();
    let mut child = command(tmp.path())
        .env("ZH_TEST_WRITER_LOCK_HOLD", "1")
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let output = child.stdout.take().unwrap();
    let mut found = false;
    for line in BufReader::new(output).lines() {
        if line.unwrap().contains("WRITER_LOCK_READY") {
            found = true;
            break;
        }
    }
    assert!(found, "child did not acquire the writer lock");
    assert!(WriterLock::acquire(&dir).is_err());
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(WriterLock::acquire(&dir).is_ok());
}

#[test]
fn rejects_untrusted_directories_symlinks_hardlinks_and_file_permissions() {
    let tmp = tempdir().unwrap();
    fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let path = tmp.path().join("docker-writer.lock");
    let dir = File::open(tmp.path()).unwrap();
    let outside = tempdir().unwrap();
    let secret = outside.path().join("secret");
    fs::write(&secret, "preserve").unwrap();
    symlink(&secret, &path).unwrap();
    assert!(WriterLock::acquire(&dir).is_err());
    assert_eq!(fs::read_to_string(&secret).unwrap(), "preserve");
    fs::remove_file(&path).unwrap();
    let shared = tmp.path().join("shared");
    fs::write(&shared, "preserve").unwrap();
    fs::set_permissions(&shared, fs::Permissions::from_mode(0o600)).unwrap();
    fs::hard_link(&shared, &path).unwrap();
    assert!(WriterLock::acquire(&dir).is_err());
    fs::remove_file(&path).unwrap();
    fs::write(&path, "").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(WriterLock::acquire(&dir).is_err());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o755)).unwrap();
    assert!(WriterLock::acquire(&dir).is_err());
}

fn legacy(path: &std::path::Path) -> Command {
    let mut command = Command::new("sh");
    command
        .arg(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../apps/runtime/entrypoint.sh"),
        )
        .env("ZAWERTUN_WRITER_DIRECTORY", path)
        .env(
            "ZH_TEST_SERVER",
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../apps/runtime/server.mjs"),
        );
    command
}

#[test]
fn rust_writer_prevents_legacy_entrypoint_from_executing_any_command() {
    let directory = tempdir().unwrap();
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let descriptor = File::open(directory.path()).unwrap();
    let held = WriterLock::acquire(&descriptor).unwrap();
    let result = legacy(directory.path())
        .args(["node", "-e", "console.log('UNSAFE_START')"])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(75));
    assert!(result.stdout.is_empty());
    drop(held);
    let result = legacy(directory.path())
        .args(["node", "-e", "console.log('LEGACY_READY')"])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert_eq!(
        String::from_utf8(result.stdout).unwrap().trim(),
        "LEGACY_READY"
    );
}

#[test]
fn running_node_holds_same_kernel_lease_until_process_crash() {
    let directory = tempdir().unwrap();
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let descriptor = File::open(directory.path()).unwrap();
    let mut node = legacy(directory.path())
        .args([
            "node",
            "-e",
            "import(require('node:url').pathToFileURL(process.env.ZH_TEST_SERVER).href).then(m=>{m.verifyWriterDescriptor();console.log('LEGACY_READY');setInterval(()=>{},1000)})",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let output = node.stdout.take().unwrap();
    let line = BufReader::new(output).lines().next().unwrap().unwrap();
    assert_eq!(line, "LEGACY_READY");
    assert!(WriterLock::acquire(&descriptor).is_err());
    assert_eq!(
        legacy(directory.path())
            .args(["node", "-e", "process.exit(0)"])
            .status()
            .unwrap()
            .code(),
        Some(75)
    );
    node.kill().unwrap();
    node.wait().unwrap();
    assert!(WriterLock::acquire(&descriptor).is_ok());
}

#[test]
fn legacy_launcher_refuses_insecure_or_linked_lock_resources() {
    let directory = tempdir().unwrap();
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o755)).unwrap();
    assert!(!legacy(directory.path())
        .args(["node", "-e", "process.exit(0)"])
        .status()
        .unwrap()
        .success());
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let outside = tempdir().unwrap();
    let target = outside.path().join("file");
    fs::write(&target, b"preserve").unwrap();
    let lock = directory.path().join("docker-writer.lock");
    symlink(&target, &lock).unwrap();
    assert!(!legacy(directory.path())
        .args(["node", "-e", "process.exit(0)"])
        .status()
        .unwrap()
        .success());
    fs::remove_file(&lock).unwrap();
    fs::set_permissions(&target, fs::Permissions::from_mode(0o600)).unwrap();
    fs::hard_link(&target, &lock).unwrap();
    assert!(!legacy(directory.path())
        .args(["node", "-e", "process.exit(0)"])
        .status()
        .unwrap()
        .success());
    assert_eq!(fs::read(&target).unwrap(), b"preserve");
}

#[test]
fn bare_node_cannot_validate_a_writer_descriptor_without_the_launcher() {
    let directory = tempdir().unwrap();
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let descriptor = File::open(directory.path()).unwrap();
    let held = WriterLock::acquire(&descriptor).unwrap();
    let server =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../apps/runtime/server.mjs");
    let status = Command::new("node").args(["-e", "import(require('node:url').pathToFileURL(process.env.ZH_TEST_SERVER).href).then(m=>m.verifyWriterDescriptor())"])
        .env("ZH_TEST_SERVER", server).env("ZAWERTUN_WRITER_DIRECTORY", directory.path())
        .stdout(Stdio::null()).stderr(Stdio::null()).status().unwrap();
    assert!(!status.success());
    drop(held);
}

#[test]
fn last_owner_drop_unlocks_even_while_unrelated_fork_retains_descriptor() {
    use std::{
        os::{fd::AsRawFd, unix::net::UnixStream},
        process,
    };
    struct Forked {
        pid: libc::pid_t,
        signal: Option<UnixStream>,
    }
    impl Drop for Forked {
        fn drop(&mut self) {
            drop(self.signal.take()); // EOF lets the child exit on every assertion path.
            loop {
                let result = unsafe { libc::waitpid(self.pid, std::ptr::null_mut(), 0) };
                if result >= 0
                    || std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted
                {
                    break;
                }
            }
        }
    }
    let directory = tempdir().unwrap();
    fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let descriptor = File::open(directory.path()).unwrap();
    let held = WriterLock::acquire(&descriptor).unwrap();
    let (parent, child) = UnixStream::pair().unwrap();
    let pid = unsafe { libc::fork() };
    assert!(pid >= 0, "fork failed: {}", std::io::Error::last_os_error());
    if pid == 0 {
        // Multithreaded test process: child performs ONLY async-signal-safe
        // syscalls, no allocation, locks, destructors or Rust runtime calls.
        unsafe {
            libc::close(parent.as_raw_fd());
            let mut byte = 0u8;
            libc::read(child.as_raw_fd(), (&mut byte as *mut u8).cast(), 1);
            libc::_exit(0);
        }
    }
    assert_ne!(pid as u32, process::id());
    drop(child);
    let _fork = Forked {
        pid,
        signal: Some(parent),
    };
    drop(held);
    assert_eq!(
        command(directory.path()).status().unwrap().code(),
        Some(0),
        "an unrelated fork's inherited descriptor must not prolong a completed owner's lease"
    );
    assert!(WriterLock::acquire(&descriptor).is_ok());
}
