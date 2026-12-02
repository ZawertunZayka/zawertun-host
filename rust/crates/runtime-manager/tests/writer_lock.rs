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
