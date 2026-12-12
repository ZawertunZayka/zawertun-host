//! Experimental read-only Unix-socket service for isolated comparisons.
//! It does not implement the storage broker's write, mount or lifecycle API.
pub mod listener;
mod representation;
mod shared_binding;
mod watcher;
pub use watcher::MetadataWatcher;

use axum::{
    body::Body,
    extract::{OriginalUri, State},
    http::{header, HeaderMap, Method, Response, StatusCode},
    routing::any,
    Router,
};
use futures_util::StreamExt;
use percent_encoding::percent_decode_str;
use representation::{byte_range, ByteRange, Validators};
use std::{
    ffi::CString,
    fs::File,
    io,
    os::fd::{AsFd, AsRawFd, FromRawFd},
    os::unix::fs::MetadataExt,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;
use uuid::Uuid;
use zawertun_storage_read::open_static;

#[derive(Clone)]
pub struct StaticRoot(
    Arc<File>,
    Arc<tokio::sync::Semaphore>,
    bool,
    Arc<tokio::sync::Semaphore>,
    Duration,
    Arc<AdmissionStats>,
    Option<Arc<shared_binding::SharedBindings>>,
);

#[derive(Default)]
struct AdmissionStats {
    queue_full: AtomicU64,
    queue_wait_timeout: AtomicU64,
}

/// Administrator-controlled experimental limits; no request may choose them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReaderLimits {
    pub workers: usize,
    pub queued: usize,
    pub queue_timeout: Duration,
}
impl Default for ReaderLimits {
    fn default() -> Self {
        Self {
            workers: 4,
            queued: 32,
            queue_timeout: Duration::from_secs(1),
        }
    }
}
impl ReaderLimits {
    pub fn validate(self) -> io::Result<Self> {
        if !(1..=16).contains(&self.workers)
            || self.queued > 256
            || self.queue_timeout < Duration::from_millis(50)
            || self.queue_timeout > Duration::from_secs(5)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid static reader limits",
            ));
        }
        Ok(self)
    }
}
impl StaticRoot {
    /// Fixture-only: files need not be mounted project images.
    pub fn from_directory(directory: File) -> io::Result<Self> {
        Self::with_limits(directory, false, ReaderLimits::default())
    }

    pub fn with_limits(
        directory: File,
        require_mount: bool,
        limits: ReaderLimits,
    ) -> io::Result<Self> {
        let limits = limits.validate()?;
        if !directory.metadata()?.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected directory",
            ));
        }
        Ok(Self(
            Arc::new(directory),
            Arc::new(tokio::sync::Semaphore::new(limits.workers)),
            require_mount,
            Arc::new(tokio::sync::Semaphore::new(limits.workers + limits.queued)),
            limits.queue_timeout,
            Arc::new(AdmissionStats::default()),
            None,
        ))
    }

    /// Root-only account constructor for a trusted absolute operator path.
    pub fn from_shared_accounts_path(
        path: &std::path::Path,
        limits: ReaderLimits,
    ) -> io::Result<Self> {
        Self::from_shared_accounts(shared_binding::open_projects_path(path)?, limits)
    }

    /// Root-only experimental account mode. Unknown projects require a trusted
    /// index refresh; every admitted project still receives fresh binding validation.
    pub fn from_shared_accounts(directory: File, limits: ReaderLimits) -> io::Result<Self> {
        let bindings = shared_binding::SharedBindings::new(&directory)?;
        let mut root = Self::with_limits(directory, true, limits)?;
        root.6 = Some(Arc::new(bindings));
        Ok(root)
    }

    /// Arm notifications on the already validated, pinned metadata directory.
    pub fn watch_shared_accounts(&self) -> io::Result<MetadataWatcher> {
        self.6
            .as_ref()
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::Unsupported, "reader is not in account mode")
            })?
            .watch()
    }

    /// Trusted reload only; public cache misses never trigger fleet scans.
    /// A scan shares bounded reader slots and retains them after cancellation.
    pub async fn reload_shared_accounts(&self) -> io::Result<usize> {
        let bindings = self.6.clone().ok_or_else(|| {
            io::Error::new(io::ErrorKind::Unsupported, "reader is not in account mode")
        })?;
        let queued = self
            .3
            .clone()
            .try_acquire_owned()
            .map_err(|_| io::Error::new(io::ErrorKind::WouldBlock, "reader queue is full"))?;
        let worker = tokio::time::timeout(self.4, self.1.clone().acquire_owned())
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::WouldBlock, "reader workers are busy"))?
            .map_err(|_| io::Error::other("reader workers unavailable"))?;
        tokio::task::spawn_blocking(move || {
            let _slots = (queued, worker);
            bindings.refresh()
        })
        .await
        .map_err(|_| io::Error::other("reader reload task failed"))?
    }

    /// Require every project directory to be a distinct mounted ext4 image.
    pub fn from_mounted_directory(directory: File) -> io::Result<Self> {
        Self::with_limits(directory, true, ReaderLimits::default())
    }
}

pub fn router(root: StaticRoot) -> Router {
    Router::new().fallback(any(serve)).with_state(root)
}

fn encoded_path_is_valid(path: &str) -> bool {
    let mut bytes = path.bytes();
    while let Some(c) = bytes.next() {
        if c == b'%'
            && !(bytes.next().is_some_and(|x| x.is_ascii_hexdigit())
                && bytes.next().is_some_and(|x| x.is_ascii_hexdigit()))
        {
            return false;
        }
    }
    true
}

fn mime(path: &str) -> &'static str {
    match path
        .rsplit('/')
        .next()
        .unwrap_or("")
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .as_deref()
    {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("js" | "mjs") => "application/javascript; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("txt") => "text/plain; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("ico") => "image/vnd.microsoft.icon",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn empty(status: StatusCode) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .unwrap()
}

async fn serve(
    State(root): State<StaticRoot>,
    method: Method,
    headers: HeaderMap,
    OriginalUri(uri): OriginalUri,
) -> Response<Body> {
    if method != Method::GET && method != Method::HEAD {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    let path = uri.path();
    if path == "/_health" {
        let body = if method == Method::HEAD {
            Body::empty()
        } else if root.6.is_some() {
            Body::from("{\"status\":\"ok\",\"storage_mode\":\"account\",\"binding_attestation\":1}")
        } else {
            Body::from("{\"status\":\"ok\"}")
        };
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CACHE_CONTROL, "no-store")
            .body(body)
            .unwrap();
    }
    // The listener socket is private and the backend never proxies this route.
    // Counts identify which bounded admission rule produced a 503.
    if path == "/_metrics" {
        let body = if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(format!(
                "{{\"queue_full\":{},\"queue_wait_timeout\":{}}}",
                root.5.queue_full.load(Ordering::Relaxed),
                root.5.queue_wait_timeout.load(Ordering::Relaxed)
            ))
        };
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CACHE_CONTROL, "no-store")
            .body(body)
            .unwrap();
    }
    let Some(rest) = path.strip_prefix("/public/") else {
        return empty(StatusCode::NOT_FOUND);
    };
    let (project, relative) = rest.split_once('/').unwrap_or((rest, ""));
    let Ok(uuid) = Uuid::parse_str(project) else {
        return empty(StatusCode::NOT_FOUND);
    };
    if uuid.to_string() != project || relative.len() > 2048 || !encoded_path_is_valid(relative) {
        return empty(StatusCode::NOT_FOUND);
    }
    let Ok(decoded) = percent_decode_str(relative).decode_utf8() else {
        return empty(StatusCode::NOT_FOUND);
    };
    let relative = decoded.into_owned();
    let media = if relative.is_empty() || relative.ends_with('/') {
        "text/html; charset=utf-8"
    } else {
        mime(&relative)
    };
    let project = project.to_owned();
    let Ok(admitted) = root.3.clone().try_acquire_owned() else {
        root.5.queue_full.fetch_add(1, Ordering::Relaxed);
        return empty(StatusCode::SERVICE_UNAVAILABLE);
    };
    let permit = match tokio::time::timeout(root.4, root.1.clone().acquire_owned()).await {
        Ok(Ok(permit)) => permit,
        _ => {
            root.5.queue_wait_timeout.fetch_add(1, Ordering::Relaxed);
            return empty(StatusCode::SERVICE_UNAVAILABLE);
        }
    };
    let opened = tokio::task::spawn_blocking(move || {
        // Keep both slots until openat has finished even when the caller disconnects.
        let opened = (|| -> io::Result<_> {
            let name = CString::new(project.as_str()).map_err(|_| io::ErrorKind::InvalidInput)?;
            // SAFETY: name is NUL terminated, root is open, and ownership of a successful fd transfers to File.
            let fd = unsafe {
                libc::openat(
                    root.0.as_raw_fd(),
                    name.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                return Err(io::Error::last_os_error());
            }
            let directory = unsafe { File::from_raw_fd(fd) };
            if root.2 {
                // An unmounted project directory must never expose the underlying
                // host directory. The existing broker allocates each project on a
                // distinct ext4 loop device; refuse unmounted and other filesystems.
                let metadata = directory.metadata()?;
                if metadata.dev() == root.0.metadata()?.dev() {
                    return Err(io::Error::other("project image is not mounted"));
                }
                let mut stat: libc::statfs = unsafe { std::mem::zeroed() };
                if unsafe { libc::fstatfs(directory.as_raw_fd(), &mut stat) } != 0 {
                    return Err(io::Error::last_os_error());
                }
                if stat.f_type as u64 != 0xEF53 {
                    return Err(io::Error::other("project filesystem is not ext4"));
                }
            }
            if let Some(bindings) = &root.6 {
                bindings.attest(&project, &directory)?;
            }
            let file = open_static(directory.as_fd(), &relative)?;
            if let Some(bindings) = &root.6 {
                bindings.attest(&project, &directory)?;
            }
            let metadata = file.file.metadata()?;
            if metadata.len() != file.size || metadata.nlink() != 1 {
                return Err(io::Error::other("static file changed during open"));
            }
            let validators = Validators::from_metadata(&metadata);
            Ok((file, validators))
        })();
        (opened, permit, admitted)
    })
    .await;
    let Ok((Ok((file, validators)), permit, admitted)) = opened else {
        return empty(StatusCode::NOT_FOUND);
    };
    let mut response = Response::builder()
        .header(header::ETAG, &validators.etag)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-cache");
    if let Some(date) = &validators.last_modified {
        response = response.header(header::LAST_MODIFIED, date);
    }
    if validators.not_modified(&headers) {
        return response
            .status(StatusCode::NOT_MODIFIED)
            .header(header::CONTENT_LENGTH, file.size)
            .body(Body::empty())
            .unwrap();
    }
    // Range is defined for GET. HEAD reports the complete representation size.
    let range = if method == Method::GET && validators.allows_range(&headers) {
        byte_range(&headers, file.size)
    } else {
        ByteRange::Full
    };
    let (status, start, length) = match range {
        ByteRange::Full => (StatusCode::OK, 0, file.size),
        ByteRange::Partial { start, length } => {
            response = response.header(
                header::CONTENT_RANGE,
                format!("bytes {}-{}/{}", start, start + length - 1, file.size),
            );
            (StatusCode::PARTIAL_CONTENT, start, length)
        }
        ByteRange::Unsatisfiable => {
            return response
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", file.size))
                .header(header::CONTENT_LENGTH, 0)
                .body(Body::empty())
                .unwrap();
        }
    };
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        let mut source = tokio::fs::File::from_std(file.file);
        if start != 0 && source.seek(std::io::SeekFrom::Start(start)).await.is_err() {
            return empty(StatusCode::INTERNAL_SERVER_ERROR);
        }
        // Hold both permits and the original descriptor through the bounded
        // stream. Growth or rename cannot expand/reopen the selected range.
        let stream =
            ReaderStream::with_capacity(source.take(length), 64 * 1024).map(move |chunk| {
                let _held = (&permit, &admitted);
                chunk
            });
        Body::from_stream(stream)
    };
    response
        .status(status)
        .header(header::CONTENT_TYPE, media)
        .header(header::CONTENT_LENGTH, length)
        .body(body)
        .unwrap()
}
