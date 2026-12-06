//! Bounded remote activity bookkeeping owned by the recovered coordinator,
//! never by HTTP connections. Only an explicit trusted completion releases an
//! active lifecycle lease. Starting/failed records require recovery if the
//! backend loses their outcome; no TTL pretends a live operation has ended.
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, time::Duration};
use tokio::{sync::Mutex, time::Instant};
use uuid::Uuid;
use zawertun_project_lifecycle::{Lease, LeaseKind};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    Http,
    Sftp,
    Terminal,
    Background,
}
impl Kind {
    pub(crate) fn lease(self) -> LeaseKind {
        match self {
            Self::Http => LeaseKind::Http,
            Self::Sftp => LeaseKind::Sftp,
            Self::Terminal => LeaseKind::Terminal,
            Self::Background => LeaseKind::Background,
        }
    }
}
#[derive(Serialize)]
pub(crate) struct View {
    pub token: Uuid,
    pub state: &'static str,
    pub kind: Kind,
}
enum Phase {
    Reserved(Instant),
    Starting,
    Active(Lease),
    Failed,
    Rejected,
}
struct Entry {
    owner: Uuid,
    project: Uuid,
    kind: Kind,
    phase: Phase,
}
impl Entry {
    fn view(&self, token: Uuid) -> View {
        View {
            token,
            kind: self.kind,
            state: match &self.phase {
                Phase::Reserved(_) => "reserved",
                Phase::Starting => "starting",
                Phase::Active(_) => "active",
                Phase::Failed => "failed",
                Phase::Rejected => "rejected",
            },
        }
    }
    fn expired(&self, now: Instant) -> bool {
        matches!(self.phase, Phase::Reserved(deadline) if deadline <= now)
    }
}
#[derive(Clone, Copy)]
pub(crate) enum BookError {
    Missing,
    Full,
    InProgress,
}
#[derive(Default)]
pub(crate) struct ActivityBook {
    entries: Mutex<HashMap<Uuid, Entry>>,
}
impl ActivityBook {
    pub(crate) async fn reserve(
        &self,
        owner: Uuid,
        project: Uuid,
        kind: Kind,
    ) -> Result<View, BookError> {
        let mut entries = self.entries.lock().await;
        let now = Instant::now();
        entries.retain(|_, entry| !entry.expired(now));
        if entries.len() >= 256
            || entries
                .values()
                .filter(|entry| entry.project == project)
                .count()
                >= 16
        {
            return Err(BookError::Full);
        }
        let token = loop {
            let token = Uuid::new_v4();
            if !entries.contains_key(&token) {
                break token;
            }
        };
        let entry = Entry {
            owner,
            project,
            kind,
            phase: Phase::Reserved(now + Duration::from_secs(60)),
        };
        let view = entry.view(token);
        entries.insert(token, entry);
        Ok(view)
    }
    pub(crate) async fn start(
        &self,
        owner: Uuid,
        project: Uuid,
        token: Uuid,
    ) -> Result<(View, bool, Kind), BookError> {
        let mut entries = self.entries.lock().await;
        let entry = entries
            .get_mut(&token)
            .filter(|entry| entry.owner == owner && entry.project == project)
            .ok_or(BookError::Missing)?;
        if entry.expired(Instant::now()) {
            entries.remove(&token);
            return Err(BookError::Missing);
        }
        let launch = matches!(entry.phase, Phase::Reserved(_));
        if launch {
            entry.phase = Phase::Starting;
        }
        Ok((entry.view(token), launch, entry.kind))
    }
    pub(crate) async fn finish(&self, token: Uuid, result: Result<Lease, bool>) {
        let mut entries = self.entries.lock().await;
        // Starting entries cannot be removed by any public operation. Retain a
        // permit rather than release it if an internal invariant ever breaks.
        if let Some(entry) = entries
            .get_mut(&token)
            .filter(|entry| matches!(entry.phase, Phase::Starting))
        {
            entry.phase = match result {
                Ok(lease) => Phase::Active(lease),
                Err(true) => Phase::Rejected,
                Err(false) => Phase::Failed,
            };
        } else if let Ok(lease) = result {
            std::mem::forget(lease);
        }
    }
    pub(crate) async fn status(
        &self,
        owner: Uuid,
        project: Uuid,
        token: Uuid,
    ) -> Result<View, BookError> {
        let mut entries = self.entries.lock().await;
        let entry = entries
            .get(&token)
            .filter(|entry| entry.owner == owner && entry.project == project)
            .ok_or(BookError::Missing)?;
        if entry.expired(Instant::now()) {
            entries.remove(&token);
            return Err(BookError::Missing);
        }
        Ok(entry.view(token))
    }
    pub(crate) async fn complete(
        &self,
        owner: Uuid,
        project: Uuid,
        token: Uuid,
    ) -> Result<(), BookError> {
        let mut entries = self.entries.lock().await;
        let entry = entries
            .get(&token)
            .filter(|entry| entry.owner == owner && entry.project == project)
            .ok_or(BookError::Missing)?;
        match &entry.phase {
            Phase::Reserved(_) | Phase::Rejected => {}
            // Read the held permit to make ownership explicit; removal below is
            // the only active-release path while the coordinator is alive.
            Phase::Active(lease) => {
                let _ = lease;
            }
            Phase::Starting | Phase::Failed => return Err(BookError::InProgress),
        }
        entries.remove(&token);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(value: u128) -> Uuid {
        Uuid::from_u128(value)
    }
    #[tokio::test(start_paused = true)]
    async fn reservations_expire_but_started_and_failed_entries_never_do() {
        let book = ActivityBook::default();
        let reserved = book
            .reserve(id(1), id(2), Kind::Http)
            .await
            .unwrap_or_else(|_| panic!("reserve"));
        let starting = book
            .reserve(id(1), id(2), Kind::Sftp)
            .await
            .unwrap_or_else(|_| panic!("reserve"));
        assert!(
            book.start(id(1), id(2), starting.token)
                .await
                .unwrap_or_else(|_| panic!("start"))
                .1
        );
        assert!(
            !book
                .start(id(1), id(2), starting.token)
                .await
                .unwrap_or_else(|_| panic!("start"))
                .1
        );
        tokio::time::advance(Duration::from_secs(61)).await;
        assert!(matches!(
            book.start(id(1), id(2), reserved.token).await,
            Err(BookError::Missing)
        ));
        assert_eq!(
            book.status(id(1), id(2), starting.token)
                .await
                .unwrap_or_else(|_| panic!("status"))
                .state,
            "starting"
        );
        assert!(matches!(
            book.complete(id(1), id(2), starting.token).await,
            Err(BookError::InProgress)
        ));
        book.finish(starting.token, Err(false)).await;
        tokio::time::advance(Duration::from_secs(3600)).await;
        assert_eq!(
            book.status(id(1), id(2), starting.token)
                .await
                .unwrap_or_else(|_| panic!("status"))
                .state,
            "failed"
        );
        assert!(matches!(
            book.complete(id(1), id(2), starting.token).await,
            Err(BookError::InProgress)
        ));
    }
    #[tokio::test]
    async fn global_and_project_caps_are_atomic_and_wrong_identities_cannot_complete() {
        let book = std::sync::Arc::new(ActivityBook::default());
        let mut tasks = Vec::new();
        for _ in 0..32 {
            let book = book.clone();
            tasks.push(tokio::spawn(async move {
                book.reserve(id(1), id(2), Kind::Http).await.is_ok()
            }));
        }
        let mut accepted = 0;
        for task in tasks {
            accepted += usize::from(task.await.unwrap());
        }
        assert_eq!(accepted, 16);
        for project in 3..18 {
            for _ in 0..16 {
                assert!(book
                    .reserve(id(1), id(project), Kind::Terminal)
                    .await
                    .is_ok());
            }
        }
        assert_eq!(book.entries.lock().await.len(), 256);
        assert!(matches!(
            book.reserve(id(1), id(18), Kind::Http).await,
            Err(BookError::Full)
        ));
        let token = *book.entries.lock().await.keys().next().unwrap();
        assert!(matches!(
            book.complete(id(999), id(2), token).await,
            Err(BookError::Missing)
        ));
        assert_eq!(book.entries.lock().await.len(), 256);
    }
    #[tokio::test]
    async fn safe_rejection_can_be_explicitly_completed_but_unknown_tokens_never_recreate() {
        let book = ActivityBook::default();
        let token = book
            .reserve(id(1), id(2), Kind::Background)
            .await
            .unwrap_or_else(|_| panic!("reserve"))
            .token;
        book.start(id(1), id(2), token)
            .await
            .unwrap_or_else(|_| panic!("start"));
        book.finish(token, Err(true)).await;
        assert_eq!(
            book.status(id(1), id(2), token)
                .await
                .unwrap_or_else(|_| panic!("status"))
                .state,
            "rejected"
        );
        assert!(book.complete(id(1), id(2), token).await.is_ok());
        assert!(matches!(
            book.start(id(1), id(2), token).await,
            Err(BookError::Missing)
        ));
    }
}
