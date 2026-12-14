//! Experimental persistent desired state for PHP projects.
//!
//! This library is not an authentication, Docker or single-owner service.
//! Its caller must independently authorize the actor and owner, stop all
//! legacy writers before bootstrap, and coordinate actual Docker operations.
//! A legacy writer can bypass these checks; detected drift is a closed error.
pub mod php;
pub mod sftp;

use sqlx::{postgres::PgRow, PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Desired {
    Enabled,
    ManualStopped,
}
impl Desired {
    fn name(self) -> &'static str {
        match self {
            Self::Enabled => "enabled",
            Self::ManualStopped => "manual_stopped",
        }
    }
    fn status(self) -> &'static str {
        match self {
            Self::Enabled => "running",
            Self::ManualStopped => "stopped",
        }
    }
    fn parse(value: &str) -> Result<Self, Error> {
        match value {
            "enabled" => Ok(Self::Enabled),
            "manual_stopped" => Ok(Self::ManualStopped),
            _ => Err(Error::InvalidState),
        }
    }
    fn legacy(value: &str) -> Result<Self, Error> {
        match value {
            "running" => Ok(Self::Enabled),
            "stopped" => Ok(Self::ManualStopped),
            _ => Err(Error::InvalidState),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Version {
    pub epoch: Uuid,
    pub revision: i64,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Intent {
    pub project: Uuid,
    pub owner: Uuid,
    pub desired: Desired,
    pub version: Version,
    pub eligible: bool,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    NotFound,
    UnsupportedProject,
    NeedsBootstrap,
    InvalidState,
    LegacyDrift,
    StaleVersion,
    AccountBlocked,
    VersionExhausted,
    InvalidPageSize,
    Database,
}
impl From<sqlx::Error> for Error {
    fn from(_: sqlx::Error) -> Self {
        Self::Database
    }
}

#[derive(Clone)]
pub struct IntentStore {
    pool: PgPool,
}
impl IntentStore {
    /// Callers must configure a bounded pool and transport appropriate to the
    /// environment. No URLs, credentials or user data are logged here.
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    /// Read a consistent statement snapshot, refusing unsupported projects,
    /// missing intent and legacy status drift. Wake must additionally require
    /// `eligible` and recheck after queuing, immediately before Docker work.
    pub async fn load(&self, project: Uuid, owner: Uuid) -> Result<Intent, Error> {
        let row=sqlx::query("SELECT p.id,p.user_id,p.runtime,p.execution_mode,p.status, NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until <= now())) AS eligible, i.epoch,i.revision,i.desired FROM projects p JOIN users u ON u.id=p.user_id LEFT JOIN rust_project_intents i ON i.project_id=p.id WHERE p.id=$1 AND p.user_id=$2")
            .bind(project).bind(owner).fetch_optional(&self.pool).await?.ok_or(Error::NotFound)?;
        parse_intent_row(&row)
    }

    /// Ordered, bounded recovery scan. The supervisor must finish each page
    /// before advancing the cursor and independently inspect Docker identity.
    /// Any legacy drift aborts recovery rather than silently skipping a row.
    pub async fn recovery_page(&self, after: Uuid, limit: i64) -> Result<Vec<Intent>, Error> {
        if !(1..=500).contains(&limit) {
            return Err(Error::InvalidPageSize);
        }
        let rows=sqlx::query("SELECT p.id,p.user_id,p.runtime,p.execution_mode,p.status, NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until <= now())) AS eligible, i.epoch,i.revision,i.desired FROM rust_project_intents i JOIN projects p ON p.id=i.project_id JOIN users u ON u.id=p.user_id WHERE i.project_id > $1 ORDER BY i.project_id LIMIT $2")
            .bind(after).bind(limit).fetch_all(&self.pool).await?;
        rows.iter().map(parse_intent_row).collect()
    }

    /// One statement snapshot after Docker inspection. The extra row catches
    /// growth even if a new UUID sorts before an already scanned cursor.
    pub async fn verify_recovery(&self, expected: &[Intent]) -> Result<(), Error> {
        if expected.len() > 10_000 {
            return Err(Error::InvalidPageSize);
        }
        let rows=sqlx::query("SELECT p.id,p.user_id,p.runtime,p.execution_mode,p.status,
            NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until <= now())) AS eligible,
            i.epoch,i.revision,i.desired FROM rust_project_intents i
            LEFT JOIN projects p ON p.id=i.project_id LEFT JOIN users u ON u.id=p.user_id
            ORDER BY i.project_id LIMIT $1")
            .bind(expected.len() as i64+1).fetch_all(&self.pool).await?;
        if rows.len() != expected.len() {
            return Err(Error::StaleVersion);
        }
        for (row, intent) in rows.iter().zip(expected) {
            if parse_intent_row(row)? != *intent {
                return Err(Error::StaleVersion);
            }
        }
        Ok(())
    }

    /// Explicit one-time bootstrap for a single already existing project.
    /// The caller must put legacy operations in maintenance mode first.
    pub async fn bootstrap(&self, project: Uuid, owner: Uuid) -> Result<Intent, Error> {
        let mut tx = self.pool.begin().await?;
        let row = lock_project(&mut tx, project, owner).await?;
        let (status, eligible) = project_row(&row)?;
        let desired = Desired::legacy(&status)?;
        let epoch = Uuid::new_v4();
        let row=sqlx::query("INSERT INTO rust_project_intents(project_id,epoch,revision,desired) VALUES($1,$2,0,$3) ON CONFLICT(project_id) DO NOTHING RETURNING epoch,revision,desired")
            .bind(project).bind(epoch).bind(desired.name()).fetch_optional(&mut *tx).await?;
        let Some(row) = row else {
            return Err(Error::StaleVersion);
        };
        let version = Version {
            epoch: row.try_get("epoch")?,
            revision: row.try_get("revision")?,
        };
        tx.commit().await?;
        Ok(Intent {
            project,
            owner,
            desired,
            version,
            eligible,
        })
    }

    /// Compare-and-set desired state and the legacy project's status in the
    /// same transaction. The supplied actor must have been authorized by the
    /// trusted backend; this library does not grant access by itself.
    pub async fn set_desired(
        &self,
        project: Uuid,
        owner: Uuid,
        actor: Uuid,
        expected: Version,
        target: Desired,
    ) -> Result<Intent, Error> {
        let mut tx = self.pool.begin().await?;
        let row = lock_project(&mut tx, project, owner).await?;
        let (status, eligible) = project_row(&row)?;
        let current=sqlx::query("SELECT epoch,revision,desired FROM rust_project_intents WHERE project_id=$1 FOR UPDATE")
            .bind(project).fetch_optional(&mut *tx).await?.ok_or(Error::NeedsBootstrap)?;
        let current_version = Version {
            epoch: current.try_get("epoch")?,
            revision: current.try_get("revision")?,
        };
        let desired = Desired::parse(&current.try_get::<String, _>("desired")?)?;
        if status != desired.status() {
            return Err(Error::LegacyDrift);
        }
        if current_version != expected {
            return Err(Error::StaleVersion);
        }
        if target == Desired::Enabled && !eligible {
            return Err(Error::AccountBlocked);
        }
        if target == desired {
            tx.commit().await?;
            return Ok(Intent {
                project,
                owner,
                desired,
                version: current_version,
                eligible,
            });
        }
        let revision = current_version
            .revision
            .checked_add(1)
            .ok_or(Error::VersionExhausted)?;
        if current_version.revision < 0 {
            return Err(Error::InvalidState);
        }
        sqlx::query("UPDATE projects SET status=$2 WHERE id=$1")
            .bind(project)
            .bind(target.status())
            .execute(&mut *tx)
            .await?;
        sqlx::query("UPDATE rust_project_intents SET desired=$2,revision=$3,updated_at=now() WHERE project_id=$1")
            .bind(project).bind(target.name()).bind(revision).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO audit_logs(id,user_id,action) VALUES($1,$2,$3)")
            .bind(Uuid::new_v4())
            .bind(actor)
            .bind(format!(
                "project.runtime.desired:{project}:{}",
                target.name()
            ))
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(Intent {
            project,
            owner,
            desired: target,
            version: Version {
                epoch: current_version.epoch,
                revision,
            },
            eligible,
        })
    }
}

async fn lock_project(
    tx: &mut Transaction<'_, Postgres>,
    project: Uuid,
    owner: Uuid,
) -> Result<PgRow, Error> {
    sqlx::query("SELECT p.id,p.user_id,p.runtime,p.execution_mode,p.status, NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until <= now())) AS eligible FROM projects p JOIN users u ON u.id=p.user_id WHERE p.id=$1 AND p.user_id=$2 FOR UPDATE OF p,u")
        .bind(project).bind(owner).fetch_optional(&mut **tx).await?.ok_or(Error::NotFound)
}
fn project_row(row: &PgRow) -> Result<(String, bool), Error> {
    let runtime: String = row.try_get("runtime")?;
    let mode: String = row.try_get("execution_mode")?;
    if runtime != "php" || mode != "docker" {
        return Err(Error::UnsupportedProject);
    }
    Ok((row.try_get("status")?, row.try_get("eligible")?))
}
fn parse_intent_row(row: &PgRow) -> Result<Intent, Error> {
    let (status, eligible) = project_row(row)?;
    let project: Uuid = row.try_get("id")?;
    let owner: Uuid = row.try_get("user_id")?;
    let epoch: Option<Uuid> = row.try_get("epoch")?;
    let Some(epoch) = epoch else {
        return Err(Error::NeedsBootstrap);
    };
    let revision: Option<i64> = row.try_get("revision")?;
    let desired: Option<String> = row.try_get("desired")?;
    let desired = Desired::parse(desired.as_deref().ok_or(Error::InvalidState)?)?;
    let revision = revision.filter(|n| *n >= 0).ok_or(Error::InvalidState)?;
    if status != desired.status() {
        return Err(Error::LegacyDrift);
    }
    Ok(Intent {
        project,
        owner,
        desired,
        version: Version { epoch, revision },
        eligible,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_legacy_values_are_bootstrappable() {
        assert_eq!(Desired::legacy("running"), Ok(Desired::Enabled));
        assert_eq!(Desired::legacy("stopped"), Ok(Desired::ManualStopped));
        for state in ["creating", "deleting", "error", "exited", "", "RUNNING"] {
            assert_eq!(Desired::legacy(state), Err(Error::InvalidState));
        }
    }
    #[test]
    fn desired_database_encoding_is_strict_and_reversible() {
        for x in [Desired::Enabled, Desired::ManualStopped] {
            assert_eq!(Desired::parse(x.name()), Ok(x));
            assert_eq!(Desired::legacy(x.status()), Ok(x));
        }
        for x in ["stopped", "sleeping", "disabled", ""] {
            assert_eq!(Desired::parse(x), Err(Error::InvalidState));
        }
    }
}
