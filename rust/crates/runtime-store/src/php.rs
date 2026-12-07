//! Authoritative PHP identity/intent metadata for fleet collection. Image,
//! network, host isolation and session quiescence require independent proofs.
use crate::{parse_intent_row, Error, Intent};
use sqlx::{postgres::PgRow, PgPool, Postgres, Row, Transaction};
use std::{collections::HashSet, fmt};
use uuid::Uuid;

#[derive(Clone, Eq, PartialEq)]
pub struct PhpRecord {
    pub intent: Intent,
    pub container_id: String,
    pub slug: String,
    pub memory_mib: u32,
    pub storage_mib: u32,
}
impl fmt::Debug for PhpRecord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PhpRecord(<redacted>)")
    }
}
/// Persisted provisioning approval, distinct from legacy observation metadata.
/// Still not host attestation, writer authorization or a runtime start permit.
#[derive(Clone, Eq, PartialEq)]
pub struct ApprovedPhpRecord {
    pub project: PhpRecord,
    pub generation: Uuid,
    pub image_id: String,
    pub network_id: String,
    pub nano_cpus: u64,
    pub pids_limit: u32,
    pub restore_mode: bool,
    pub start_requested: bool,
}
impl fmt::Debug for ApprovedPhpRecord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("ApprovedPhpRecord(<redacted>)")
    }
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PhpSnapshotError {
    InvalidLimit,
    Capacity,
    InvalidPolicy,
    NeedsBootstrap,
    NeedsRecovery,
    Changed,
    Database,
}
impl From<sqlx::Error> for PhpSnapshotError {
    fn from(_: sqlx::Error) -> Self {
        Self::Database
    }
}
#[derive(Clone)]
pub struct PhpSnapshotStore {
    pool: PgPool,
}
impl PhpSnapshotStore {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
    /// Retains blocked/stopped projects. No writes or automatic legacy bootstrap.
    /// This is not a trusted source of image/network IDs: those are not persisted
    /// in projects and MUST NOT be inferred from the container under inspection.
    pub async fn snapshot(&self, limit: usize) -> Result<Vec<PhpRecord>, PhpSnapshotError> {
        let rows = self.read_rows(limit, false).await?;
        parse_records(&rows)
    }
    /// Requires a complete applied private recipe for every PHP project. Missing
    /// table is Database; missing/pending/uncertain rows never fall back to legacy.
    /// No approval is written or inferred from Docker. Historical restore/start
    /// flags do not replace current desired state or account eligibility.
    pub async fn approved_snapshot(
        &self,
        limit: usize,
    ) -> Result<Vec<ApprovedPhpRecord>, PhpSnapshotError> {
        let rows = self.read_rows(limit, true).await?;
        let projects = parse_records(&rows)?;
        rows.iter()
            .zip(projects)
            .map(|(row, project)| parse_approved(row, project))
            .collect()
    }
    /// Read one owner's target by primary key, independently of unrelated
    /// project recovery state. Fleet-wide discovery and recovery still require
    /// approved_snapshot; this is only a fresh per-target admission observation.
    /// A missing/wrong-owner target is None, never a legacy-policy fallback.
    pub async fn approved_project(
        &self,
        project: Uuid,
        owner: Uuid,
    ) -> Result<Option<ApprovedPhpRecord>, PhpSnapshotError> {
        if project.is_nil() || owner.is_nil() {
            return Err(PhpSnapshotError::InvalidPolicy);
        }
        let mut tx = self.read_transaction().await?;
        let row = sqlx::query(APPROVED_PROJECT_QUERY)
            .bind(project)
            .bind(owner)
            .fetch_optional(&mut *tx)
            .await?;
        tx.commit().await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let mut records = parse_records(std::slice::from_ref(&row))?;
        let record = records.pop().ok_or(PhpSnapshotError::InvalidPolicy)?;
        // Defensive identity check: SQL predicates are not substitute authority
        // for the project/owner returned by an approved record parser.
        if record.intent.project != project || record.intent.owner != owner {
            return Err(PhpSnapshotError::InvalidPolicy);
        }
        parse_approved(&row, record).map(Some)
    }
    pub async fn revalidate_approved(
        &self,
        before: &[ApprovedPhpRecord],
        limit: usize,
    ) -> Result<(), PhpSnapshotError> {
        if before != self.approved_snapshot(limit).await? {
            return Err(PhpSnapshotError::Changed);
        }
        Ok(())
    }
    async fn read_rows(
        &self,
        limit: usize,
        approved: bool,
    ) -> Result<Vec<PgRow>, PhpSnapshotError> {
        if !(1..=300).contains(&limit) {
            return Err(PhpSnapshotError::InvalidLimit);
        }
        let mut tx = self.read_transaction().await?;
        let orphan: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM rust_project_intents i LEFT JOIN projects p ON p.id=i.project_id WHERE p.id IS NULL OR p.runtime <> 'php' OR p.execution_mode <> 'docker')").fetch_one(&mut *tx).await?;
        if orphan {
            return Err(PhpSnapshotError::NeedsRecovery);
        }
        let query = if approved {
            APPROVED_QUERY
        } else {
            LEGACY_QUERY
        };
        let rows = sqlx::query(query)
            .bind((limit + 1) as i64)
            .fetch_all(&mut *tx)
            .await?;
        if rows.len() > limit {
            return Err(PhpSnapshotError::Capacity);
        }
        tx.commit().await?;
        Ok(rows)
    }
    async fn read_transaction(&self) -> Result<Transaction<'_, Postgres>, PhpSnapshotError> {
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
        Ok(tx)
    }
    /// Observation fence only; does not exclude external Docker or DB writers.
    pub async fn revalidate(
        &self,
        before: &[PhpRecord],
        limit: usize,
    ) -> Result<(), PhpSnapshotError> {
        if before != self.snapshot(limit).await? {
            return Err(PhpSnapshotError::Changed);
        }
        Ok(())
    }
}
const LEGACY_QUERY: &str = "SELECT p.id,p.user_id,p.runtime,p.execution_mode,p.status,p.slug,p.container_id,p.memory_mb,p.storage_mb,NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until<=now())) AS eligible,i.epoch,i.revision,i.desired FROM projects p LEFT JOIN users u ON u.id=p.user_id LEFT JOIN rust_project_intents i ON i.project_id=p.id WHERE p.runtime='php' ORDER BY p.id LIMIT $1";
// Both reads share the exact same policy projection. The only query variants
// are compile-time literals; all caller identities remain bound UUID values.
macro_rules! approved_query {
    ($suffix:literal) => { concat!("SELECT p.id,p.user_id,p.runtime,p.execution_mode,p.status,p.slug,p.container_id,p.memory_mb,p.storage_mb,NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until<=now())) AS eligible,i.epoch,i.revision,i.desired,c.project_id AS configuration_project,c.owner_id AS configuration_owner,c.generation,c.state AS configuration_state,c.restore_mode,c.start_requested,c.expected_runtime,c.expected_slug,c.expected_memory_mb,c.expected_nano_cpus,c.expected_pids_limit,c.expected_image_id,c.expected_network_id,c.applied_runtime,c.applied_slug,c.applied_memory_mb,c.applied_nano_cpus,c.applied_pids_limit,c.applied_image_id,c.applied_network_id,c.container_id AS applied_container_id FROM projects p LEFT JOIN users u ON u.id=p.user_id LEFT JOIN rust_project_intents i ON i.project_id=p.id LEFT JOIN project_runtime_configuration c ON c.project_id=p.id", $suffix) };
}
const APPROVED_QUERY: &str = approved_query!(" WHERE p.runtime='php' ORDER BY p.id LIMIT $1");
const APPROVED_PROJECT_QUERY: &str = approved_query!(" WHERE p.id=$1 AND p.user_id=$2");
fn parse_records(rows: &[PgRow]) -> Result<Vec<PhpRecord>, PhpSnapshotError> {
    let mut records = Vec::with_capacity(rows.len());
    let mut containers = HashSet::new();
    for row in rows {
        let intent = parse_intent_row(row).map_err(|error| match error {
            Error::NeedsBootstrap => PhpSnapshotError::NeedsBootstrap,
            Error::Database => PhpSnapshotError::Database,
            _ => PhpSnapshotError::NeedsRecovery,
        })?;
        let container: Option<String> = row.try_get("container_id")?;
        let slug: String = row.try_get("slug")?;
        let memory: i32 = row.try_get("memory_mb")?;
        let storage: i32 = row.try_get("storage_mb")?;
        let container = container.ok_or(PhpSnapshotError::InvalidPolicy)?;
        if intent.project.is_nil()
            || intent.owner.is_nil()
            || intent.version.epoch.is_nil()
            || !valid_slug(&slug)
            || !valid_id(&container)
            || !containers.insert(container.clone())
            || memory <= 0
            || storage <= 0
        {
            return Err(PhpSnapshotError::InvalidPolicy);
        }
        records.push(PhpRecord {
            intent,
            container_id: container,
            slug,
            memory_mib: memory as u32,
            storage_mib: storage as u32,
        });
    }
    Ok(records)
}

fn parse_approved(row: &PgRow, project: PhpRecord) -> Result<ApprovedPhpRecord, PhpSnapshotError> {
    let configuration: Option<Uuid> = row.try_get("configuration_project")?;
    if configuration != Some(project.intent.project) {
        return Err(PhpSnapshotError::NeedsRecovery);
    }
    let state: String = row.try_get("configuration_state")?;
    if state != "applied" {
        return Err(PhpSnapshotError::NeedsRecovery);
    }
    let owner: Uuid = row.try_get("configuration_owner")?;
    let generation: Uuid = row.try_get("generation")?;
    let runtime: String = row.try_get("expected_runtime")?;
    let slug: String = row.try_get("expected_slug")?;
    let memory: i32 = row.try_get("expected_memory_mb")?;
    let nano_cpus: i64 = row.try_get("expected_nano_cpus")?;
    let pids: i32 = row.try_get("expected_pids_limit")?;
    let image_id: String = row.try_get("expected_image_id")?;
    let network_id: String = row.try_get("expected_network_id")?;
    let restore_mode: bool = row.try_get("restore_mode")?;
    let start_requested: bool = row.try_get("start_requested")?;
    if owner != project.intent.owner
        || generation.is_nil()
        || runtime != "php"
        || slug != project.slug
        || !(32..=4096).contains(&memory)
        || memory as u32 != project.memory_mib
        || !(50_000_000..=4_000_000_000).contains(&nano_cpus)
        || !(8..=512).contains(&pids)
        || !image_id.strip_prefix("sha256:").is_some_and(valid_id)
        || !valid_id(&network_id)
        || (restore_mode && start_requested)
        || row
            .try_get::<Option<String>, _>("applied_runtime")?
            .as_deref()
            != Some(runtime.as_str())
        || row.try_get::<Option<String>, _>("applied_slug")?.as_deref() != Some(slug.as_str())
        || row.try_get::<Option<i32>, _>("applied_memory_mb")? != Some(memory)
        || row.try_get::<Option<i64>, _>("applied_nano_cpus")? != Some(nano_cpus)
        || row.try_get::<Option<i32>, _>("applied_pids_limit")? != Some(pids)
        || row
            .try_get::<Option<String>, _>("applied_image_id")?
            .as_deref()
            != Some(image_id.as_str())
        || row
            .try_get::<Option<String>, _>("applied_network_id")?
            .as_deref()
            != Some(network_id.as_str())
        || row
            .try_get::<Option<String>, _>("applied_container_id")?
            .as_deref()
            != Some(project.container_id.as_str())
    {
        return Err(PhpSnapshotError::InvalidPolicy);
    }
    Ok(ApprovedPhpRecord {
        project,
        generation,
        image_id,
        network_id,
        nano_cpus: nano_cpus as u64,
        pids_limit: pids as u32,
        restore_mode,
        start_requested,
    })
}
fn valid_slug(slug: &str) -> bool {
    (3..=32).contains(&slug.len())
        && slug.as_bytes()[0].is_ascii_lowercase()
        && slug.as_bytes()[slug.len() - 1].is_ascii_alphanumeric()
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
fn valid_id(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn slug_is_safe_for_the_existing_prompt_recipe() {
        for slug in ["abc", "a-b", "a12"] {
            assert!(valid_slug(slug));
        }
        for slug in [
            "ab", "-abc", "ABC", "abc-", "abc\n", "abc$()", "abc/def", "ąbc",
        ] {
            assert!(!valid_slug(slug));
        }
        assert!(!valid_slug(&"a".repeat(33)));
    }
    #[test]
    fn requires_full_immutable_container_identity() {
        assert!(valid_id(&"a".repeat(64)));
        for id in [
            "a".repeat(63),
            "A".repeat(64),
            "g".repeat(64),
            "sha256:".to_owned() + &"a".repeat(64),
        ] {
            assert!(!valid_id(&id));
        }
    }
}
