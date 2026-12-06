//! Read-only native-SFTP policy metadata. This is not authorization or proof of
//! Docker/host isolation, writer exclusion, quiescence, or a complete fleet.
use sqlx::{postgres::PgRow, PgPool, Row};
use std::fmt;
use uuid::Uuid;

#[derive(Clone, Eq, PartialEq)]
pub struct NativeSftpRecord {
    pub project: Uuid,
    pub owner: Uuid,
    pub generation: Uuid,
    pub container_id: String,
    pub image_id: String,
    pub network_name: String,
    pub network_id: String,
    pub public_key: String,
    pub port: u16,
    pub runtime: String,
    pub status: String,
    pub eligible: bool,
    pub restore_mode: bool,
}
// Do not accidentally send identities, keys or deployment metadata to logs.
impl fmt::Debug for NativeSftpRecord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("NativeSftpRecord(<redacted>)")
    }
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SftpSnapshotError {
    InvalidLimit,
    Capacity,
    InvalidPolicy,
    NeedsRecovery,
    Changed,
    Database,
}
impl From<sqlx::Error> for SftpSnapshotError {
    fn from(_: sqlx::Error) -> Self {
        Self::Database
    }
}
#[derive(Clone)]
pub struct SftpSnapshotStore {
    pool: PgPool,
}
impl SftpSnapshotStore {
    /// Caller supplies a bounded pool and trusted connection configuration.
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
    pub async fn snapshot(&self, limit: usize) -> Result<Vec<NativeSftpRecord>, SftpSnapshotError> {
        if !(1..=300).contains(&limit) {
            return Err(SftpSnapshotError::InvalidLimit);
        }
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .execute(&mut *tx)
            .await?;
        sqlx::query("SET LOCAL statement_timeout='5s'")
            .execute(&mut *tx)
            .await?;
        sqlx::query("SET LOCAL lock_timeout='3s'")
            .execute(&mut *tx)
            .await?;
        // Legacy metadata cannot silently disappear just because no private
        // policy row was persisted. Do not recover it from live Docker Env.
        let missing: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM projects p LEFT JOIN project_sftp_configuration c ON c.project_id=p.id WHERE p.sftp_port IS NOT NULL AND c.project_id IS NULL)")
            .fetch_one(&mut *tx).await?;
        if missing {
            return Err(SftpSnapshotError::NeedsRecovery);
        }
        // Scan private configuration, not just eligible users: pending, orphaned
        // and blocked records may not disappear from an adoption audit.
        let rows = sqlx::query("SELECT c.project_id,c.owner_id,c.generation,c.state,c.restore_mode,c.desired_public_key,c.expected_image_id,c.network_name,c.expected_network_id,c.applied_public_key,c.applied_image_id,c.applied_network_name,c.applied_network_id,c.container_id,c.port,p.user_id,p.runtime,p.execution_mode,p.status,p.sftp_port,NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until<=now())) AS eligible FROM project_sftp_configuration c LEFT JOIN projects p ON p.id=c.project_id LEFT JOIN users u ON u.id=p.user_id ORDER BY c.project_id LIMIT $1")
            .bind((limit + 1) as i64)
            .fetch_all(&mut *tx)
            .await?;
        if rows.len() > limit {
            return Err(SftpSnapshotError::Capacity);
        }
        let result = rows.iter().map(parse).collect::<Result<Vec<_>, _>>()?;
        // Duplicate immutable identities cannot describe independent projects.
        let mut containers = std::collections::HashSet::new();
        let mut ports = std::collections::HashSet::new();
        if result
            .iter()
            .any(|row| !containers.insert(&row.container_id) || !ports.insert(row.port))
        {
            return Err(SftpSnapshotError::InvalidPolicy);
        }
        tx.commit().await?;
        Ok(result)
    }
    /// Detect any persisted change around independent Docker inspection. This
    /// is an observation fence, not exclusion of concurrent legacy writers.
    pub async fn revalidate(
        &self,
        before: &[NativeSftpRecord],
        limit: usize,
    ) -> Result<(), SftpSnapshotError> {
        let after = self.snapshot(limit).await?;
        if before != after {
            return Err(SftpSnapshotError::Changed);
        }
        Ok(())
    }
}
fn full_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|v| v.is_ascii_hexdigit() && !v.is_ascii_uppercase())
}
fn public_key(value: &str) -> bool {
    if value.chars().count() > 2000 || value.trim() != value || value.chars().any(char::is_control)
    {
        return false;
    }
    let Some((algorithm, rest)) = value.split_once(' ') else {
        return false;
    };
    if !matches!(algorithm, "ssh-ed25519" | "ssh-rsa" | "ecdsa-sha2-nistp256") {
        return false;
    }
    let body = rest.split_once(' ').map_or(rest, |(body, _)| body);
    let data = body.trim_end_matches('=');
    !data.is_empty()
        && data
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || v == b'+' || v == b'/')
}
fn parse(row: &PgRow) -> Result<NativeSftpRecord, SftpSnapshotError> {
    let invalid = SftpSnapshotError::InvalidPolicy;
    let state: String = row.try_get("state")?;
    if state != "applied" {
        return Err(SftpSnapshotError::NeedsRecovery);
    }
    let owner: Uuid = row.try_get("owner_id")?;
    let project: Uuid = row.try_get("project_id")?;
    let generation: Uuid = row.try_get("generation")?;
    if project.is_nil() || owner.is_nil() || generation.is_nil() {
        return Err(invalid);
    }
    let current_owner: Option<Uuid> = row.try_get("user_id")?;
    let runtime: Option<String> = row.try_get("runtime")?;
    let status: Option<String> = row.try_get("status")?;
    let mode: Option<String> = row.try_get("execution_mode")?;
    let port: Option<i32> = row.try_get("port")?;
    let current_port: Option<i32> = row.try_get("sftp_port")?;
    let eligible: Option<bool> = row.try_get("eligible")?;
    let key: Option<String> = row.try_get("applied_public_key")?;
    let image: Option<String> = row.try_get("applied_image_id")?;
    let network: Option<String> = row.try_get("applied_network_name")?;
    let network_id: Option<String> = row.try_get("applied_network_id")?;
    let container: Option<String> = row.try_get("container_id")?;
    let runtime = runtime.ok_or(invalid)?;
    let status = status.ok_or(invalid)?;
    let port = port.ok_or(invalid)?;
    let key = key.ok_or(invalid)?;
    let image = image.ok_or(invalid)?;
    let network = network.ok_or(invalid)?;
    let network_id = network_id.ok_or(invalid)?;
    let container = container.ok_or(invalid)?;
    if current_owner != Some(owner)
        || mode.as_deref() != Some("docker")
        || !matches!(runtime.as_str(), "php" | "static")
        || !matches!(status.as_str(), "running" | "stopped")
        || !(1024..=65535).contains(&port)
        || current_port != Some(port)
        || !public_key(&key)
        || !image.strip_prefix("sha256:").is_some_and(full_id)
        || !matches!(network.as_str(), "zawertun-sftp" | "zawertun-egress")
        || !full_id(&network_id)
        || !full_id(&container)
        || row.try_get::<String, _>("desired_public_key")? != key
        || row.try_get::<String, _>("expected_image_id")? != image
        || row.try_get::<String, _>("network_name")? != network
        || row.try_get::<String, _>("expected_network_id")? != network_id
    {
        return Err(invalid);
    }
    Ok(NativeSftpRecord {
        project,
        owner,
        generation,
        container_id: container,
        image_id: image,
        network_name: network,
        network_id,
        public_key: key,
        port: port as u16,
        runtime,
        status,
        eligible: eligible.ok_or(invalid)?,
        restore_mode: row.try_get("restore_mode")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn key_syntax_never_accepts_controls_or_noncanonical_pastes() {
        for value in [
            "ssh-ed25519 AAAA school",
            "ssh-rsa AB==",
            "ecdsa-sha2-nistp256 AB+/",
        ] {
            assert!(public_key(value));
        }
        for value in [
            "ssh-ed25519 A=A",
            "ssh-ed25519 =",
            "ssh-ed25519 AAAA\nsecond",
            "ssh-ed25519 AAAA\u{85}comment",
            " ssh-ed25519 AAAA",
            "ssh-ed25519 AAAA ",
            "unsupported AAAA",
        ] {
            assert!(!public_key(value));
        }
    }
}
