//! Read-only compatibility handshake and explicit on-wire API pinning.
//! Bollard 0.21.1's URI join drops a leading API prefix for absolute paths;
//! selecting ClientVersion alone therefore does not pin actual requests.
//! This transport is not authorization, fleet validation or host attestation.
use axum::http::{uri::PathAndQuery, Uri};
use bollard::{ClientVersion, Docker, API_DEFAULT_VERSION};
use std::{fmt, time::Duration};

const FLOOR: u16 = 44;
const CEILING: u16 = 53;
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TransportError {
    InvalidConfig,
    Unavailable,
    Timeout,
    InvalidHandshake,
    Incompatible,
    Client,
}
impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidConfig => "invalid Docker transport configuration",
            Self::Unavailable => "Docker transport unavailable",
            Self::Timeout => "Docker transport handshake timed out",
            Self::InvalidHandshake => "invalid Docker API handshake",
            Self::Incompatible => "Docker API version outside supported policy",
            Self::Client => "Docker transport initialization failed",
        })
    }
}
impl std::error::Error for TransportError {}
fn minor(version: &str) -> Option<u16> {
    if version.len() > 8 {
        return None;
    }
    let (major, minor) = version.split_once('.')?;
    if major != "1" || minor.is_empty() || !minor.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let value = minor.parse::<u16>().ok()?;
    (format!("1.{value}") == version).then_some(value)
}
fn select(minimum: &str, maximum: &str) -> Result<u16, TransportError> {
    let maximum = minor(maximum).ok_or(TransportError::Incompatible)?;
    let minimum = minor(minimum).ok_or(TransportError::Incompatible)?;
    let selected = maximum.min(CEILING);
    if minimum > maximum || selected < minimum.max(FLOOR) {
        return Err(TransportError::Incompatible);
    }
    Ok(selected)
}
fn with_path(uri: &Uri, path: &str) -> Result<Uri, TransportError> {
    let mut parts = uri.clone().into_parts();
    parts.path_and_query = Some(
        path.parse::<PathAndQuery>()
            .map_err(|_| TransportError::Client)?,
    );
    Uri::from_parts(parts).map_err(|_| TransportError::Client)
}
fn pin_uri(uri: &Uri, selected: u16) -> Result<Uri, TransportError> {
    let mut path = uri.path();
    if let Some((version, rest)) = path.strip_prefix("/v").and_then(|v| v.split_once('/')) {
        if minor(version).is_some() {
            path = &path[path.len() - rest.len() - 1..];
        }
    }
    let query = uri.query().map(|q| format!("?{q}")).unwrap_or_default();
    with_path(uri, &format!("/v1.{selected}{path}{query}"))
}

/// The private bootstrap client sends only GET /version and is never returned.
/// Its response comes from the same privileged local daemon as inspect, not
/// tenant data. Bollard handles HTTP framing; handshake latency is capped at
/// five seconds. No daemon body or socket path is included in returned errors.
/// Clone and with_timeout retain the modifier; do not replace it downstream.
pub async fn connect_with_pinned_api(
    socket: &str,
    timeout_secs: u64,
) -> Result<Docker, TransportError> {
    if !std::path::Path::new(socket).is_absolute()
        || socket.len() > 4096
        || !(1..=60).contains(&timeout_secs)
    {
        return Err(TransportError::InvalidConfig);
    }
    let bootstrap = Docker::connect_with_unix(socket, timeout_secs.min(5), API_DEFAULT_VERSION)
        .map_err(|_| TransportError::Client)?
        .with_request_modifier(|mut request| {
            *request.method_mut() = axum::http::Method::GET;
            *request.uri_mut() = with_path(request.uri(), "/version")
                .unwrap_or_else(|_| Uri::from_static("/version"));
            request
        });
    let version = tokio::time::timeout(
        Duration::from_secs(timeout_secs.min(5)),
        bootstrap.version(),
    )
    .await
    .map_err(|_| TransportError::Timeout)?
    .map_err(|_| TransportError::Unavailable)?;
    let selected = select(
        version
            .min_api_version
            .as_deref()
            .ok_or(TransportError::InvalidHandshake)?,
        version
            .api_version
            .as_deref()
            .ok_or(TransportError::InvalidHandshake)?,
    )?;
    let docker = Docker::connect_with_unix(
        socket,
        timeout_secs,
        &ClientVersion {
            major_version: 1,
            minor_version: selected.into(),
        },
    )
    .map_err(|_| TransportError::Client)?;
    Ok(docker.with_request_modifier(move |mut request| {
        match pin_uri(request.uri(), selected) {
            Ok(uri) => *request.uri_mut() = uri,
            Err(_) => {
                // A fixed prefix plus valid original URI cannot normally fail.
                // Never forward an unpinned mutation on an unexpected failure.
                *request.method_mut() = axum::http::Method::GET;
                *request.uri_mut() = Uri::from_static("/__zawertun_invalid_transport__");
            }
        }
        request
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_prefix_preserves_authority_query_and_replaces_existing_version() {
        for path in [
            "/containers/json?all=true&filters=%7B%7D",
            "/v1.53/containers/json?all=true&filters=%7B%7D",
        ] {
            let uri: Uri = format!("unix://abcdef{path}").parse().unwrap();
            let pinned = pin_uri(&uri, 48).unwrap();
            assert_eq!(
                pinned.to_string(),
                "unix://abcdef/v1.48/containers/json?all=true&filters=%7B%7D"
            );
        }
    }
    #[test]
    fn compatibility_is_bounded_and_fail_closed() {
        assert_eq!(select("1.24", "1.99"), Ok(53));
        assert_eq!(select("1.24", "1.48"), Ok(48));
        for (minimum, maximum) in [
            ("1.24", "1.43"),
            ("1.54", "1.99"),
            ("1.24", "2.48"),
            ("1.50", "1.49"),
            ("1.024", "1.48"),
        ] {
            assert_eq!(select(minimum, maximum), Err(TransportError::Incompatible));
        }
    }
}
