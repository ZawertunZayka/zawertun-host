//! Experimental read-only Unix-socket service for isolated comparisons.
//! It does not implement the storage broker's write, mount or lifecycle API.
pub mod listener;

use axum::{
    body::Body,
    extract::{OriginalUri, State},
    http::{header, Method, Response, StatusCode},
    routing::any,
    Router,
};
use futures_util::StreamExt;
use percent_encoding::percent_decode_str;
use std::{
    ffi::CString,
    fs::File,
    io,
    os::fd::{AsFd, AsRawFd, FromRawFd},
    os::unix::fs::MetadataExt,
    sync::Arc,
    time::Duration,
};
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;
use uuid::Uuid;
use zawertun_storage_read::open_static;

#[derive(Clone)]
pub struct StaticRoot(
    Arc<File>,
    Arc<tokio::sync::Semaphore>,
    bool,
    Arc<tokio::sync::Semaphore>,
);
impl StaticRoot {
    /// Fixture-only: files need not be mounted project images.
    pub fn from_directory(directory: File) -> io::Result<Self> {
        if !directory.metadata()?.is_dir() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected directory",
            ));
        }
        Ok(Self(
            Arc::new(directory),
            Arc::new(tokio::sync::Semaphore::new(4)),
            false,
            Arc::new(tokio::sync::Semaphore::new(36)),
        ))
    }

    /// Require every project directory to be a distinct mounted ext4 image.
    pub fn from_mounted_directory(directory: File) -> io::Result<Self> {
        let mut root = Self::from_directory(directory)?;
        root.2 = true;
        Ok(root)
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
    OriginalUri(uri): OriginalUri,
) -> Response<Body> {
    if method != Method::GET && method != Method::HEAD {
        return empty(StatusCode::METHOD_NOT_ALLOWED);
    }
    let path = uri.path();
    if path == "/_health" {
        let body = if method == Method::HEAD {
            Body::empty()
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
        return empty(StatusCode::SERVICE_UNAVAILABLE);
    };
    let Ok(Ok(permit)) =
        tokio::time::timeout(Duration::from_secs(1), root.1.clone().acquire_owned()).await
    else {
        return empty(StatusCode::SERVICE_UNAVAILABLE);
    };
    let opened = tokio::task::spawn_blocking(move || {
        // Keep both slots until openat has finished even when the caller disconnects.
        let opened = (|| -> io::Result<_> {
            let name = CString::new(project).map_err(|_| io::ErrorKind::InvalidInput)?;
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
            open_static(directory.as_fd(), &relative)
        })();
        (opened, permit, admitted)
    })
    .await;
    let Ok((Ok(file), permit, admitted)) = opened else {
        return empty(StatusCode::NOT_FOUND);
    };
    let body = if method == Method::HEAD {
        Body::empty()
    } else {
        // Hold the permit until the response stream is closed or cancelled.
        let stream = ReaderStream::with_capacity(
            tokio::fs::File::from_std(file.file).take(file.size),
            64 * 1024,
        )
        .map(move |chunk| {
            let _held = (&permit, &admitted);
            chunk
        });
        Body::from_stream(stream)
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, media)
        .header(header::CONTENT_LENGTH, file.size)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-cache")
        .body(body)
        .unwrap()
}
