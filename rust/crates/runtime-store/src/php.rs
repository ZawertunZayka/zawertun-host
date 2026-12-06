//! Authoritative PHP identity/intent metadata for fleet collection. Image,
//! network, host isolation and session quiescence require independent proofs.
use crate::{parse_intent_row, Error, Intent};
use sqlx::{PgPool, Row};
use std::{collections::HashSet, fmt};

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
        if !(1..=300).contains(&limit) {
            return Err(PhpSnapshotError::InvalidLimit);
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
        let orphan: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM rust_project_intents i LEFT JOIN projects p ON p.id=i.project_id WHERE p.id IS NULL OR p.runtime <> 'php' OR p.execution_mode <> 'docker')").fetch_one(&mut *tx).await?;
        if orphan {
            return Err(PhpSnapshotError::NeedsRecovery);
        }
        let rows = sqlx::query("SELECT p.id,p.user_id,p.runtime,p.execution_mode,p.status,p.slug,p.container_id,p.memory_mb,p.storage_mb,NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until<=now())) AS eligible,i.epoch,i.revision,i.desired FROM projects p LEFT JOIN users u ON u.id=p.user_id LEFT JOIN rust_project_intents i ON i.project_id=p.id WHERE p.runtime='php' ORDER BY p.id LIMIT $1")
            .bind((limit + 1) as i64).fetch_all(&mut *tx).await?;
        if rows.len() > limit {
            return Err(PhpSnapshotError::Capacity);
        }
        let mut records = Vec::with_capacity(rows.len());
        let mut containers = HashSet::new();
        for row in rows {
            let intent = parse_intent_row(&row).map_err(|error| match error {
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
        tx.commit().await?;
        Ok(records)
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
