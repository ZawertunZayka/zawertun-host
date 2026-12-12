//! Experimental shared-pool attestation. The startup index never authorizes a
//! read: fresh root metadata and source inode identity are checked on each open.
use serde::{
    de::{self, MapAccess, Visitor},
    Deserialize, Deserializer,
};
use std::{
    collections::{HashMap, HashSet},
    ffi::{CStr, CString},
    fmt,
    fs::File,
    io::{self, Read},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::MetadataExt,
    },
};
use uuid::Uuid;

const MAX_MANIFEST: u64 = 65536;
const MAX_ACCOUNTS: usize = 10000;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    owner: String,
    generation: String,
    quota_mib: u64,
    state: String,
    #[serde(deserialize_with = "unique_projects")]
    projects: HashMap<String, Binding>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    uid: u32,
    state: String,
}
fn unique_projects<'de, D: Deserializer<'de>>(d: D) -> Result<HashMap<String, Binding>, D::Error> {
    struct Unique;
    impl<'de> Visitor<'de> for Unique {
        type Value = HashMap<String, Binding>;
        fn expecting(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
            out.write_str("bounded unique project bindings")
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
            let mut values = HashMap::new();
            while let Some((id, binding)) = map.next_entry::<String, Binding>()? {
                if values.len() >= 100 || values.insert(id, binding).is_some() {
                    return Err(de::Error::custom("duplicate or excessive binding"));
                }
            }
            Ok(values)
        }
    }
    d.deserialize_map(Unique)
}
fn denied() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "shared binding unavailable",
    )
}
fn identity(value: &str) -> bool {
    Uuid::parse_str(value).is_ok_and(|id| !id.is_nil() && id.to_string() == value)
}
fn open_at(parent: &File, name: &str, directory: bool) -> io::Result<File> {
    let name = CString::new(name).map_err(|_| denied())?;
    let flags = libc::O_RDONLY
        | libc::O_CLOEXEC
        | libc::O_NOFOLLOW
        | libc::O_NONBLOCK
        | if directory { libc::O_DIRECTORY } else { 0 };
    let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_fd(fd) })
}
fn protected(file: &File, authority: u32) -> io::Result<()> {
    let m = file.metadata()?;
    if !m.is_dir() || m.uid() != authority || m.mode() & 0o022 != 0 {
        return Err(denied());
    }
    Ok(())
}
fn same(left: &File, right: &File) -> io::Result<bool> {
    let a = left.metadata()?;
    let b = right.metadata()?;
    Ok(a.dev() == b.dev() && a.ino() == b.ino())
}
fn entries(directory: &File) -> io::Result<Vec<String>> {
    let fd = unsafe { libc::fcntl(directory.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    let stream = unsafe { libc::fdopendir(fd) };
    if stream.is_null() {
        unsafe { libc::close(fd) };
        return Err(io::Error::last_os_error());
    }
    struct Stream(*mut libc::DIR);
    impl Drop for Stream {
        fn drop(&mut self) {
            unsafe { libc::closedir(self.0) };
        }
    }
    let stream = Stream(stream);
    let mut names = Vec::new();
    loop {
        unsafe {
            *libc::__errno_location() = 0;
        }
        let entry = unsafe { libc::readdir(stream.0) };
        if entry.is_null() {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(0) {
                return Err(error);
            }
            break;
        }
        let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }
            .to_str()
            .map_err(|_| denied())?;
        if name == "." || name == ".." || name == ".writer.lock" {
            continue;
        }
        if names.len() >= MAX_ACCOUNTS {
            return Err(denied());
        }
        names.push(name.to_owned());
    }
    Ok(names)
}

/// Administrator path only: no symlink or unprivileged writable ancestor.
/// Root-owned sticky ancestors (e.g. /tmp in the disposable lab) are safe only
/// because every descendant is independently required to be root-owned.
pub(crate) fn open_projects_path(path: &std::path::Path) -> io::Result<File> {
    use std::path::Component;
    if !path.is_absolute() || unsafe { libc::geteuid() } != 0 {
        return Err(denied());
    }
    let mut directory = File::open("/")?;
    for component in path.components() {
        let Component::Normal(name) = component else {
            if component == Component::RootDir {
                continue;
            }
            return Err(denied());
        };
        let parent = directory.metadata()?;
        if parent.uid() != 0 || (parent.mode() & 0o022 != 0 && parent.mode() & 0o1000 == 0) {
            return Err(denied());
        }
        directory = open_at(&directory, name.to_str().ok_or_else(denied)?, true)?;
        if directory.metadata()?.uid() != 0 {
            return Err(denied());
        }
    }
    protected(&directory, 0)?;
    Ok(directory)
}

pub(crate) struct SharedBindings {
    base: File,
    metadata: File,
    accounts: File,
    owners: HashMap<String, (String, String)>,
    authority: u32,
}
impl SharedBindings {
    pub(crate) fn new(projects: &File) -> io::Result<Self> {
        if unsafe { libc::geteuid() } != 0 {
            return Err(denied());
        }
        Self::with_authority(projects, 0)
    }
    fn with_authority(projects: &File, authority: u32) -> io::Result<Self> {
        protected(projects, authority)?;
        let base = open_at(projects, "..", true)?;
        protected(&base, authority)?;
        let selected = open_at(&base, "projects", true)?;
        if !same(projects, &selected)? {
            return Err(denied());
        }
        let metadata = open_at(&base, "account-meta", true)?;
        protected(&metadata, authority)?;
        let accounts = open_at(&base, "accounts", true)?;
        protected(&accounts, authority)?;
        let mut result = Self {
            base,
            metadata,
            accounts,
            owners: HashMap::new(),
            authority,
        };
        result.no_migration()?;
        let mut seen = HashSet::new();
        for name in entries(&result.metadata)? {
            let owner = name
                .strip_suffix(".json")
                .filter(|id| identity(id))
                .ok_or_else(denied)?;
            let manifest = result.read(owner)?;
            if manifest.state != "ready" {
                continue;
            }
            for (project, binding) in manifest.projects {
                if !seen.insert(project.clone()) {
                    return Err(denied());
                }
                if binding.state == "ready" {
                    result
                        .owners
                        .insert(project, (owner.to_owned(), manifest.generation.clone()));
                }
            }
        }
        Ok(result)
    }
    fn no_migration(&self) -> io::Result<()> {
        protected(&self.base, self.authority)?;
        protected(&self.metadata, self.authority)?;
        protected(&self.accounts, self.authority)?;
        if !same(&self.metadata, &open_at(&self.base, "account-meta", true)?)?
            || !same(&self.accounts, &open_at(&self.base, "accounts", true)?)?
        {
            return Err(denied());
        }
        let name = CString::new(".account-migration.pending").unwrap();
        let mut info: libc::stat = unsafe { std::mem::zeroed() };
        let found = unsafe {
            libc::fstatat(
                self.base.as_raw_fd(),
                name.as_ptr(),
                &mut info,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if found == 0 {
            return Err(denied());
        }
        let error = io::Error::last_os_error();
        if error.kind() == io::ErrorKind::NotFound {
            Ok(())
        } else {
            Err(error)
        }
    }
    fn read(&self, owner: &str) -> io::Result<Manifest> {
        let mut file = open_at(&self.metadata, &format!("{owner}.json"), false)?;
        let before = file.metadata()?;
        if !before.is_file()
            || before.uid() != self.authority
            || before.nlink() != 1
            || before.mode() & 0o777 != 0o600
            || before.len() == 0
            || before.len() > MAX_MANIFEST
        {
            return Err(denied());
        }
        let mut bytes = Vec::with_capacity(before.len() as usize);
        (&mut file).take(MAX_MANIFEST + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 != before.len() {
            return Err(denied());
        }
        let m: Manifest = serde_json::from_slice(&bytes).map_err(|_| denied())?;
        if m.owner != owner
            || !identity(&m.owner)
            || !identity(&m.generation)
            || !(64..=122880).contains(&m.quota_mib)
            || !["ready", "pending", "retiring"].contains(&m.state.as_str())
            || (m.state != "ready" && !m.projects.is_empty())
            || m.projects.iter().any(|(id, b)| {
                !identity(id)
                    || !(b.uid == 1000 || (20000..=89999).contains(&b.uid))
                    || !["pending", "ready", "deleting"].contains(&b.state.as_str())
            })
        {
            return Err(denied());
        }
        let after = file.metadata()?;
        if after.len() != before.len()
            || after.mtime() != before.mtime()
            || after.mtime_nsec() != before.mtime_nsec()
            || after.nlink() != 1
        {
            return Err(denied());
        }
        Ok(m)
    }
    pub(crate) fn attest(&self, project: &str, target: &File) -> io::Result<()> {
        self.no_migration()?;
        let (owner, generation) = self.owners.get(project).ok_or_else(denied)?;
        let manifest = self.read(owner)?;
        let binding = manifest
            .projects
            .get(project)
            .filter(|b| b.state == "ready")
            .ok_or_else(denied)?;
        if manifest.state != "ready" || manifest.generation != *generation {
            return Err(denied());
        }
        let pool = open_at(&self.accounts, owner, true)?;
        protected(&pool, self.authority)?;
        let source = open_at(&pool, project, true)?;
        let metadata = source.metadata()?;
        if metadata.uid() != binding.uid
            || target.metadata()?.uid() != binding.uid
            || !same(&source, target)?
        {
            return Err(denied());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{symlink, PermissionsExt},
    };
    const OWNER: &str = "11111111-1111-4111-8111-111111111111";
    const PROJECT: &str = "22222222-2222-4222-8222-222222222222";
    const OTHER: &str = "33333333-3333-4333-8333-333333333333";
    fn fixture() -> (tempfile::TempDir, SharedBindings, File) {
        let temp = tempfile::tempdir().unwrap();
        for name in ["projects", "account-meta", "accounts"] {
            fs::create_dir(temp.path().join(name)).unwrap();
        }
        fs::create_dir(temp.path().join("accounts").join(OWNER)).unwrap();
        fs::create_dir(temp.path().join("accounts").join(OWNER).join(PROJECT)).unwrap();
        let path = temp
            .path()
            .join("account-meta")
            .join(format!("{OWNER}.json"));
        fs::write(&path,format!(r#"{{"owner":"{OWNER}","generation":"{OTHER}","quota_mib":1200,"state":"ready","projects":{{"{PROJECT}":{{"uid":1000,"state":"ready"}}}}}}"#)).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        let projects = File::open(temp.path().join("projects")).unwrap();
        let bindings =
            SharedBindings::with_authority(&projects, unsafe { libc::geteuid() }).unwrap();
        let source = File::open(temp.path().join("accounts").join(OWNER).join(PROJECT)).unwrap();
        (temp, bindings, source)
    }
    #[test]
    fn fresh_state_and_inode_prevent_stale_or_wrong_leaf_admission() {
        let (temp, bindings, source) = fixture();
        // Metadata binding UID1000 is deliberate; unprivileged developer fixtures
        // skip the positive assertion if their host UID differs, negatives remain.
        if unsafe { libc::geteuid() } == 1000 {
            bindings.attest(PROJECT, &source).unwrap();
        }
        assert!(bindings.attest(OTHER, &source).is_err());
        assert!(bindings
            .attest(
                PROJECT,
                &File::open(temp.path().join("accounts").join(OWNER)).unwrap()
            )
            .is_err());
        let path = temp
            .path()
            .join("account-meta")
            .join(format!("{OWNER}.json"));
        let original = fs::read_to_string(&path).unwrap();
        let mut deleting: serde_json::Value = serde_json::from_str(&original).unwrap();
        deleting["projects"][PROJECT]["state"] = "deleting".into();
        fs::write(&path, serde_json::to_vec(&deleting).unwrap()).unwrap();
        assert!(bindings.attest(PROJECT, &source).is_err());
        fs::write(&path, original).unwrap();
        fs::write(temp.path().join(".account-migration.pending"), b"pending").unwrap();
        assert!(bindings.attest(PROJECT, &source).is_err());
    }
    #[test]
    fn rejects_symlinks_hardlinks_permissions_and_duplicate_bindings() {
        for kind in ["symlink", "hardlink", "permissions", "duplicates"] {
            let (temp, _bindings, _source) = fixture();
            let path = temp
                .path()
                .join("account-meta")
                .join(format!("{OWNER}.json"));
            match kind {
                "symlink" => {
                    let other = temp.path().join("saved");
                    fs::rename(&path, &other).unwrap();
                    symlink(other, &path).unwrap();
                }
                "hardlink" => fs::hard_link(&path, temp.path().join("saved")).unwrap(),
                "permissions" => {
                    fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap()
                }
                _ => {
                    let text = fs::read_to_string(&path).unwrap();
                    let key = format!(r#""{PROJECT}":{{"uid":1000,"state":"ready"}}"#);
                    fs::write(&path, text.replace(&key, &format!("{key},{key}"))).unwrap();
                }
            }
            assert!(SharedBindings::with_authority(
                &File::open(temp.path().join("projects")).unwrap(),
                unsafe { libc::geteuid() }
            )
            .is_err());
        }
    }
}
