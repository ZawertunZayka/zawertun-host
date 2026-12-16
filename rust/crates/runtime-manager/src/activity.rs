//! Bounded remote activity bookkeeping owned by the recovered coordinator,
//! never by HTTP connections. Only an explicit trusted completion releases an
//! active lifecycle lease. Starting/failed records require recovery if the
//! backend loses their outcome; no TTL pretends a live operation has ended.
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, time::Duration};
use tokio::{sync::Mutex, time::Instant};
use uuid::Uuid;
use zawertun_project_lifecycle::{Lease, LeaseKind};

const GLOBAL_LIMIT: usize = 256;
const PROJECT_LIMIT: usize = 16;
// Multiple projects and activity kinds share one owner's allowance. This
// keeps at least seven eighths of the book out of reach of a single owner.
const OWNER_LIMIT: usize = GLOBAL_LIMIT / 8;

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
    Rejected(Instant),
}
struct Entry {
    owner: Uuid,
    project: Uuid,
    kind: Kind,
    phase: Phase,
    terminal_attached: bool,
    http_claimed: bool,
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
                Phase::Rejected(_) => "rejected",
            },
        }
    }
    fn expired(&self, now: Instant) -> bool {
        matches!(self.phase, Phase::Reserved(deadline) | Phase::Rejected(deadline) if deadline <= now)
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
        // Sweep and count under the same lock as insertion. Count uncertain
        // outcomes until recovery, just as for the global limit.
        let mut owned = 0;
        let mut on_project = 0;
        entries.retain(|_, entry| {
            if entry.expired(now) {
                return false;
            }
            owned += usize::from(entry.owner == owner);
            on_project += usize::from(entry.project == project);
            true
        });
        if entries.len() >= GLOBAL_LIMIT || owned >= OWNER_LIMIT || on_project >= PROJECT_LIMIT {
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
            terminal_attached: false,
            http_claimed: false,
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
                // No Docker operation was admitted and no lease exists. Retain the
                // negative acknowledgement beyond the client polling deadline (65s),
                // then allow the next reservation to reclaim an abandoned slot.
                Err(true) => Phase::Rejected(Instant::now() + Duration::from_secs(90)),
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
    // A trusted HTTP reader can dial once. It still owns completion after
    // draining the response, or abandoning an unused connection.
    pub(crate) async fn claim_http(
        &self,
        owner: Uuid,
        project: Uuid,
        token: Uuid,
    ) -> Result<(), BookError> {
        let mut entries = self.entries.lock().await;
        let entry = entries
            .get_mut(&token)
            .filter(|e| e.owner == owner && e.project == project && matches!(e.kind, Kind::Http))
            .ok_or(BookError::Missing)?;
        if entry.http_claimed || !matches!(entry.phase, Phase::Active(_)) {
            return Err(BookError::InProgress);
        }
        entry.http_claimed = true;
        Ok(())
    }
    // The manager takes exclusive ownership before attempting Docker exec.
    // A client cannot release the lease through the generic completion API.
    pub(crate) async fn attach_terminal(
        &self,
        owner: Uuid,
        project: Uuid,
        token: Uuid,
    ) -> Result<(), BookError> {
        let mut entries = self.entries.lock().await;
        let entry = entries
            .get_mut(&token)
            .filter(|e| {
                e.owner == owner && e.project == project && matches!(e.kind, Kind::Terminal)
            })
            .ok_or(BookError::Missing)?;
        if entry.terminal_attached || !matches!(entry.phase, Phase::Active(_)) {
            return Err(BookError::InProgress);
        }
        entry.terminal_attached = true;
        Ok(())
    }
    pub(crate) async fn terminal_exited(&self, token: Uuid) -> Result<(), BookError> {
        let mut entries = self.entries.lock().await;
        if !entries.get(&token).is_some_and(|e| e.terminal_attached) {
            return Err(BookError::Missing);
        }
        entries.remove(&token);
        Ok(())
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
        if entry.terminal_attached {
            return Err(BookError::InProgress);
        }
        match &entry.phase {
            Phase::Reserved(_) | Phase::Rejected(_) => {}
            // Read the held permit to make ownership explicit; removal below is
            // the release path for activities not owned by the terminal bridge.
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
    #[tokio::test]
    async fn http_claim_is_scoped_active_and_single_use() {
        use zawertun_project_lifecycle::{Desired, Lifecycle, Observed};
        let book = ActivityBook::default();
        let life = Lifecycle::new(id(1), Desired::Enabled, Observed::Running);
        let token = book
            .reserve(id(2), id(1), Kind::Http)
            .await
            .ok()
            .unwrap()
            .token;
        assert!(book.claim_http(id(2), id(1), token).await.is_err());
        assert!(book.start(id(2), id(1), token).await.is_ok());
        book.finish(token, Ok(life.acquire(LeaseKind::Http).unwrap()))
            .await;
        assert!(book.claim_http(id(3), id(1), token).await.is_err());
        assert!(book.claim_http(id(2), id(3), token).await.is_err());
        let (a, b) = tokio::join!(
            book.claim_http(id(2), id(1), token),
            book.claim_http(id(2), id(1), token)
        );
        assert_ne!(a.is_ok(), b.is_ok());
        assert!(book.complete(id(2), id(1), token).await.is_ok());
        assert!(book.claim_http(id(2), id(1), token).await.is_err());
    }
    #[tokio::test]
    async fn manager_only_terminal_release() {
        use zawertun_project_lifecycle::{Desired, Lifecycle, Observed};
        let book = ActivityBook::default();
        let life = Lifecycle::new(id(1), Desired::Enabled, Observed::Running);
        let token = book
            .reserve(id(2), id(1), Kind::Terminal)
            .await
            .ok()
            .unwrap()
            .token;
        assert!(book.attach_terminal(id(2), id(1), token).await.is_err());
        assert!(book.start(id(2), id(1), token).await.is_ok());
        book.finish(token, Ok(life.acquire(LeaseKind::Terminal).unwrap()))
            .await;
        assert!(book.attach_terminal(id(3), id(1), token).await.is_err());
        assert!(book.attach_terminal(id(2), id(3), token).await.is_err());
        let (one, two) = tokio::join!(
            book.attach_terminal(id(2), id(1), token),
            book.attach_terminal(id(2), id(1), token)
        );
        assert_ne!(one.is_ok(), two.is_ok());
        assert!(book.complete(id(2), id(1), token).await.is_err());
        assert_eq!(life.snapshot().unwrap().terminal, 1);
        assert!(book.terminal_exited(token).await.is_ok());
        assert!(book.terminal_exited(token).await.is_err());
        assert_eq!(life.snapshot().unwrap().terminal, 0);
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
                    .reserve(id(project), id(project), Kind::Terminal)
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
    async fn concurrent_reservations_cannot_bypass_owner_limit_by_switching_project_or_kind() {
        let book = std::sync::Arc::new(ActivityBook::default());
        let mut tasks = Vec::new();
        for i in 0..64 {
            let book = book.clone();
            tasks.push(tokio::spawn(async move {
                let kind = [Kind::Http, Kind::Terminal, Kind::Sftp, Kind::Background][i % 4];
                let project = id(10 + (i % 5) as u128);
                (project, book.reserve(id(1), project, kind).await)
            }));
        }
        let mut accepted = Vec::new();
        for task in tasks {
            match task.await.unwrap() {
                (project, Ok(view)) => accepted.push((project, view.token)),
                (_, Err(BookError::Full)) => {}
                _ => panic!("unexpected admission outcome"),
            }
        }
        assert_eq!(accepted.len(), 32);
        assert!(book.reserve(id(2), id(20), Kind::Http).await.is_ok());
        let (project, token) = accepted[0];
        assert!(book.complete(id(1), project, token).await.is_ok());
        assert!(book.reserve(id(1), id(21), Kind::Http).await.is_ok());
        assert!(matches!(
            book.reserve(id(1), id(22), Kind::Sftp).await,
            Err(BookError::Full)
        ));
    }
    #[tokio::test(start_paused = true)]
    async fn owner_budget_recovers_only_unstarted_expired_reservations() {
        let book = ActivityBook::default();
        for project in 10..42 {
            let token = book
                .reserve(id(1), id(project), Kind::Sftp)
                .await
                .unwrap_or_else(|_| panic!("reserve"))
                .token;
            if project != 41 {
                assert!(book.start(id(1), id(project), token).await.is_ok());
                book.finish(token, Err(false)).await;
            }
        }
        tokio::time::advance(Duration::from_secs(60)).await;
        assert!(book.reserve(id(1), id(42), Kind::Http).await.is_ok());
        assert!(matches!(
            book.reserve(id(1), id(43), Kind::Http).await,
            Err(BookError::Full)
        ));
    }
    #[tokio::test(start_paused = true)]
    async fn lost_rejection_ack_recovers_slots_without_expiring_an_active_lease() {
        use zawertun_project_lifecycle::{Desired, Lifecycle, Observed};
        let book = ActivityBook::default();
        let life = Lifecycle::new(id(1), Desired::Enabled, Observed::Running);
        let mut tokens = Vec::new();
        for _ in 0..PROJECT_LIMIT {
            let token = book
                .reserve(id(2), id(1), Kind::Http)
                .await
                .ok()
                .unwrap()
                .token;
            assert!(book.start(id(2), id(1), token).await.is_ok());
            tokens.push(token);
        }
        let active = tokens.pop().unwrap();
        book.finish(active, Ok(life.acquire(LeaseKind::Http).unwrap()))
            .await;
        tokio::time::advance(Duration::from_secs(55)).await;
        for token in &tokens {
            book.finish(*token, Err(true)).await;
        }
        tokio::time::advance(Duration::from_secs(89)).await;
        assert!(matches!(
            book.reserve(id(2), id(1), Kind::Http).await,
            Err(BookError::Full)
        ));
        assert_eq!(
            book.status(id(2), id(1), tokens[0])
                .await
                .ok()
                .unwrap()
                .state,
            "rejected"
        );
        tokio::time::advance(Duration::from_secs(1)).await;
        for _ in &tokens {
            assert!(book.reserve(id(2), id(1), Kind::Http).await.is_ok());
        }
        assert!(matches!(
            book.reserve(id(2), id(1), Kind::Http).await,
            Err(BookError::Full)
        ));
        assert!(matches!(
            book.start(id(2), id(1), tokens[0]).await,
            Err(BookError::Missing)
        ));
        assert_eq!(
            book.status(id(2), id(1), active).await.ok().unwrap().state,
            "active"
        );
        assert!(book.complete(id(2), id(1), active).await.is_ok());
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
