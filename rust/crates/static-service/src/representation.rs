//! HTTP representation metadata from the already-open file descriptor.
//! Weak validators avoid promising byte identity for mutable tenant files.
use axum::http::{header, HeaderMap};
use std::{
    fs::Metadata,
    os::unix::fs::MetadataExt,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub(crate) struct Validators {
    pub etag: String,
    pub last_modified: Option<String>,
    modified: Option<SystemTime>,
    changed: Option<SystemTime>,
}
impl Validators {
    pub fn from_metadata(metadata: &Metadata) -> Self {
        let modified = metadata.modified().ok().and_then(http_time);
        let changed = u64::try_from(metadata.ctime())
            .ok()
            .map(|seconds| UNIX_EPOCH + Duration::from_secs(seconds));
        Self {
            etag: format!(
                "W/\"{:x}-{:x}-{:x}-{:x}-{:x}-{:x}-{:x}\"",
                metadata.dev(),
                metadata.ino(),
                metadata.len(),
                metadata.mtime(),
                metadata.mtime_nsec(),
                metadata.ctime(),
                metadata.ctime_nsec()
            ),
            last_modified: modified.map(httpdate::fmt_http_date),
            modified,
            changed,
        }
    }

    pub fn not_modified(&self, headers: &HeaderMap) -> bool {
        // If-None-Match takes precedence, including an invalid supplied value:
        // an invalid validator must not accidentally fall through to IMS.
        if headers.contains_key(header::IF_NONE_MATCH) {
            let mut matched = false;
            for value in headers.get_all(header::IF_NONE_MATCH) {
                let Ok(value) = value.to_str() else {
                    return false;
                };
                let Some(found) = entity_list_matches(value, &self.etag) else {
                    return false;
                };
                matched |= found;
            }
            return matched;
        }
        let Some(value) = single_header(headers, header::IF_MODIFIED_SINCE) else {
            return false;
        };
        let Ok(date) = httpdate::parse_http_date(value) else {
            return false;
        };
        self.modified.is_some_and(|modified| modified <= date)
    }

    pub fn allows_range(&self, headers: &HeaderMap) -> bool {
        if !headers.contains_key(header::IF_RANGE) {
            return true;
        }
        let Some(value) = single_header(headers, header::IF_RANGE) else {
            return false;
        };
        // Metadata-based ETags are weak, so they cannot satisfy If-Range's
        // strong comparison. A date is accepted conservatively only for an
        // unchanged inode at least 60 seconds old, with exactly matching LM.
        let Ok(date) = httpdate::parse_http_date(value) else {
            return false;
        };
        self.modified == Some(date)
            && self.changed.is_some_and(|changed| changed <= date)
            && SystemTime::now()
                .duration_since(date)
                .is_ok_and(|age| age >= Duration::from_secs(60))
    }
}

fn http_time(time: SystemTime) -> Option<SystemTime> {
    let seconds = time.duration_since(UNIX_EPOCH).ok()?.as_secs();
    // httpdate's formatter only represents years through 9999.
    (seconds <= 253_402_300_799).then(|| UNIX_EPOCH + Duration::from_secs(seconds))
}
fn single_header(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let first = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(first)
}
fn entity_list_matches(value: &str, current: &str) -> Option<bool> {
    let mut rest = value.trim_matches([' ', '\t']);
    if rest == "*" {
        return Some(true);
    }
    let current = current.strip_prefix("W/").unwrap_or(current);
    let mut matched = false;
    loop {
        let tag = rest.strip_prefix("W/").unwrap_or(rest);
        let quoted = tag.strip_prefix('"')?;
        let end = quoted.find('"')?;
        if quoted[..end].bytes().any(|b| b < 0x21 || b == 0x7f) {
            return None;
        }
        matched |= &tag[..end + 2] == current;
        rest = quoted[end + 1..].trim_start_matches([' ', '\t']);
        if rest.is_empty() {
            return Some(matched);
        }
        rest = rest.strip_prefix(',')?.trim_start_matches([' ', '\t']);
        if rest.is_empty() {
            return None;
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ByteRange {
    Full,
    Partial { start: u64, length: u64 },
    Unsatisfiable,
}

/// Ignore malformed/unknown/multipart ranges, a permitted RFC 9110 policy.
/// Valid single ranges outside the representation return 416.
pub(crate) fn byte_range(headers: &HeaderMap, size: u64) -> ByteRange {
    let Some(value) = single_header(headers, header::RANGE) else {
        return ByteRange::Full;
    };
    let Some(value) = value.strip_prefix("bytes=") else {
        return ByteRange::Full;
    };
    let Some((first, last)) = value.split_once('-') else {
        return ByteRange::Full;
    };
    let number = |part: &str| -> Option<u64> {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        Some(part.bytes().fold(0_u64, |number, digit| {
            number
                .saturating_mul(10)
                .saturating_add(u64::from(digit - b'0'))
        }))
    };
    if first.is_empty() {
        let Some(suffix) = number(last) else {
            return ByteRange::Full;
        };
        if suffix == 0 || size == 0 {
            return ByteRange::Unsatisfiable;
        }
        let length = suffix.min(size);
        return ByteRange::Partial {
            start: size - length,
            length,
        };
    }
    let Some(start) = number(first) else {
        return ByteRange::Full;
    };
    let end = if last.is_empty() {
        None
    } else {
        let Some(end) = number(last) else {
            return ByteRange::Full;
        };
        if end < start {
            return ByteRange::Full;
        }
        Some(end)
    };
    if start >= size {
        return ByteRange::Unsatisfiable;
    }
    let end = end.unwrap_or(size - 1).min(size - 1);
    ByteRange::Partial {
        start,
        length: end - start + 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn etag_lists_use_weak_comparison_and_validate_the_entire_list() {
        assert_eq!(
            entity_list_matches("\"other,tag\", W/\"ours\"", "W/\"ours\""),
            Some(true)
        );
        assert_eq!(entity_list_matches("\"ours\"", "W/\"ours\""), Some(true));
        assert_eq!(entity_list_matches("*", "W/\"ours\""), Some(true));
        for malformed in [
            "\"ours\",",
            "\"ours\" broken",
            "*, \"ours\"",
            "ours",
            "\"our s\"",
        ] {
            assert_eq!(entity_list_matches(malformed, "W/\"ours\""), None);
        }
    }
    #[test]
    fn if_range_dates_require_an_exact_old_and_unchanged_representation() {
        let old = UNIX_EPOCH + Duration::from_secs(1_000_000);
        let date = httpdate::fmt_http_date(old);
        let mut validators = Validators {
            etag: "W/\"weak\"".into(),
            last_modified: Some(date.clone()),
            modified: Some(old),
            changed: Some(old),
        };
        let mut headers = HeaderMap::new();
        headers.insert(header::IF_RANGE, date.parse().unwrap());
        assert!(validators.allows_range(&headers));
        validators.changed = Some(old + Duration::from_secs(1));
        assert!(!validators.allows_range(&headers));
        validators.changed = Some(old);
        headers.insert(
            header::IF_RANGE,
            httpdate::fmt_http_date(old - Duration::from_secs(1))
                .parse()
                .unwrap(),
        );
        assert!(!validators.allows_range(&headers));
        headers.insert(header::IF_RANGE, "W/\"weak\"".parse().unwrap());
        assert!(!validators.allows_range(&headers));
        headers.insert(header::IF_RANGE, "\"weak\"".parse().unwrap());
        assert!(!validators.allows_range(&headers));
    }
}
