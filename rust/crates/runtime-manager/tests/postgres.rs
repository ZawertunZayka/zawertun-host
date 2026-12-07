//! Explicit disposable PostgreSQL only; no production URL is accepted.
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    AssertSqlSafe,
};
use std::time::Duration;
use uuid::Uuid;
use zawertun_runtime_inspector::{
    commands::{Application, CommandConfig, CommandError},
    control::ControlError,
    intent::{PostgresStartGuard, StartGuard},
};
use zawertun_runtime_store::{Desired, IntentStore};

use std::{
    fs::File,
    os::unix::fs::PermissionsExt,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    },
};
use zawertun_runtime_inspector::{
    control::ContainerOperations,
    recovery::{PendingRecovery, RecoveryConfig, RecoveryError, RecoveryPlan, RecoveryTarget},
    writer_lock::WriterLock,
    ProjectState,
};
use zawertun_scheduler::Scheduler;

struct RecoveryCounters {
    running: AtomicBool,
    inspected: AtomicUsize,
    mutations: AtomicUsize,
}
#[derive(Clone)]
struct RecoveryOperations(Arc<RecoveryCounters>);
impl ContainerOperations for RecoveryOperations {
    async fn inspect(&self, _: Uuid, _: Uuid) -> Result<ProjectState, ControlError> {
        self.0.inspected.fetch_add(1, Ordering::SeqCst);
        let running = self.0.running.load(Ordering::SeqCst);
        Ok(ProjectState {
            running,
            status: if running { "running" } else { "exited" }.into(),
            exit_code: 0,
        })
    }
    async fn start(&self, _: Uuid) -> Result<(), ControlError> {
        self.0.mutations.fetch_add(1, Ordering::SeqCst);
        Err(ControlError::OperationFailed)
    }
    async fn stop(&self, _: Uuid) -> Result<(), ControlError> {
        self.0.mutations.fetch_add(1, Ordering::SeqCst);
        Err(ControlError::OperationFailed)
    }
}
async fn recover_pg(
    store: IntentStore,
    project: Uuid,
    owner: Uuid,
    running: bool,
) -> (
    tempfile::TempDir,
    Result<PendingRecovery<RecoveryOperations, PostgresStartGuard>, RecoveryError>,
    Arc<RecoveryCounters>,
) {
    let directory = tempfile::tempdir().unwrap();
    std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    let writer = WriterLock::acquire(&File::open(directory.path()).unwrap()).unwrap();
    let counters = Arc::new(RecoveryCounters {
        running: AtomicBool::new(running),
        inspected: AtomicUsize::new(0),
        mutations: AtomicUsize::new(0),
    });
    let guard = PostgresStartGuard::new(store.clone(), 2, Duration::from_secs(2)).unwrap();
    let pending = RecoveryPlan::new(
        vec![RecoveryTarget { project, owner }],
        RecoveryConfig {
            page_size: 1,
            ..RecoveryConfig::default()
        },
    )
    .unwrap()
    .recover(
        RecoveryOperations(counters.clone()),
        Scheduler::new(1, 4, Duration::from_secs(2)).unwrap(),
        writer,
        guard,
        store,
    )
    .await;
    (directory, pending, counters)
}

#[tokio::test]
async fn postgres_guard_rechecks_durable_stop_owner_lockout_and_database_failure() {
    let Ok(socket) = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_SOCKET") else {
        eprintln!("skipped: use tests/runtime-store-postgres.sh for disposable PostgreSQL");
        return;
    };
    assert!(socket.starts_with("/tmp/") && std::path::Path::new(&socket).is_dir());
    let username = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_USER")
        .unwrap_or_else(|_| std::env::var("USER").unwrap());
    let port = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_PORT")
        .unwrap_or_else(|_| "5432".into())
        .parse()
        .unwrap();
    let base = PgConnectOptions::new()
        .host(&socket)
        .port(port)
        .username(&username)
        .database("zawertun_runtime_store_test");
    let admin = PgPoolOptions::new()
        .max_connections(1)
        .connect_with(base.clone())
        .await
        .unwrap();
    let schema = format!("runtime_guard_{}", Uuid::new_v4().simple());
    sqlx::query(AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&admin)
        .await
        .unwrap();
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .acquire_timeout(Duration::from_secs(2))
        .connect_with(base.options([("search_path", schema.as_str())]))
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE users(id uuid PRIMARY KEY, disabled boolean NOT NULL DEFAULT false, banned boolean NOT NULL DEFAULT false, banned_until timestamptz); CREATE TABLE projects(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), runtime text NOT NULL, execution_mode text NOT NULL, status text NOT NULL); CREATE TABLE audit_logs(id uuid PRIMARY KEY, user_id uuid REFERENCES users(id), action text NOT NULL);")
        .execute(&pool).await.unwrap();
    sqlx::raw_sql(include_str!(
        "../../runtime-store/migrations/001_create_intents.sql"
    ))
    .execute(&pool)
    .await
    .unwrap();
    let owner = Uuid::new_v4();
    let outsider = Uuid::new_v4();
    let project = Uuid::new_v4();
    sqlx::query("INSERT INTO users(id) VALUES ($1),($2)")
        .bind(owner)
        .bind(outsider)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO projects(id,user_id,runtime,execution_mode,status) VALUES ($1,$2,'php','docker','running')")
        .bind(project).bind(owner).execute(&pool).await.unwrap();
    let store = IntentStore::new(pool.clone());
    let guard = PostgresStartGuard::new(store.clone(), 2, Duration::from_secs(2)).unwrap();
    assert_eq!(
        guard.authorize_start(project, owner).await,
        Err(ControlError::AuthorizationUnavailable)
    );
    let initial = store.bootstrap(project, owner).await.unwrap();
    assert_eq!(guard.authorize_start(project, owner).await, Ok(()));
    assert_eq!(
        guard.authorize_start(project, outsider).await,
        Err(ControlError::NotFound)
    );
    let mut stopped = store
        .set_desired(
            project,
            owner,
            owner,
            initial.version,
            Desired::ManualStopped,
        )
        .await
        .unwrap();
    assert_eq!(
        guard.authorize_start(project, owner).await,
        Err(ControlError::Disabled)
    );
    // Actual SQLx paging restores manual intent, without physical mutations.
    let (_directory, pending, counters) = recover_pg(store.clone(), project, owner, false).await;
    let pending = pending.unwrap();
    assert_eq!(
        (pending.summary().projects, pending.summary().running),
        (1, 0)
    );
    // Fake lab has no surviving sessions. Activation returns only the guarded
    // durable-command surface, not a bypassing raw controller clone.
    let commands = pending
        .activate_commands_after_quiescence(store.clone(), CommandConfig::default())
        .await
        .unwrap();
    assert_eq!(
        commands.wake(owner, project, Duration::from_secs(1)).await,
        Err(CommandError::Local(ControlError::Disabled))
    );
    assert_eq!(counters.mutations.load(Ordering::SeqCst), 0);
    assert_eq!(counters.inspected.load(Ordering::SeqCst), 1);
    // Real SQLx CAS and audit, composed with the recovered controller. The fake
    // runtime is stopped: enabling only changes desired state, not Docker.
    let audit_before: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_logs")
        .fetch_one(&pool)
        .await
        .unwrap();
    let enabled = commands
        .set_desired(
            owner,
            owner,
            project,
            stopped.version,
            Desired::Enabled,
            Duration::from_secs(2),
        )
        .await
        .unwrap();
    assert_eq!(enabled.application, Application::Enabled);
    assert_eq!(
        commands
            .set_desired(
                owner,
                owner,
                project,
                stopped.version,
                Desired::ManualStopped,
                Duration::from_secs(2)
            )
            .await,
        Err(CommandError::Persistence(
            zawertun_runtime_store::Error::StaleVersion
        ))
    );
    let applied = commands
        .set_desired(
            owner,
            owner,
            project,
            enabled.intent.version,
            Desired::ManualStopped,
            Duration::from_secs(2),
        )
        .await
        .unwrap();
    assert_eq!(applied.application, Application::Stopped);
    stopped = applied.intent;
    assert_eq!(store.load(project, owner).await.unwrap(), stopped);
    let audit_after: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_logs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(
        audit_after,
        audit_before + 2,
        "two committed changes and no audit for a rejected stale CAS"
    );

    assert_eq!(counters.mutations.load(Ordering::SeqCst), 0);
    drop(commands);
    let (_restart_directory, restarted, restart_counters) =
        recover_pg(store.clone(), project, owner, false).await;
    let restarted = restarted.unwrap().activate_after_quiescence();
    assert_eq!(
        restarted
            .start(owner, project, Duration::from_secs(1))
            .await,
        Err(ControlError::Disabled)
    );
    assert_eq!(restart_counters.mutations.load(Ordering::SeqCst), 0);
    drop(restarted);
    store
        .set_desired(project, owner, owner, stopped.version, Desired::Enabled)
        .await
        .unwrap();
    assert_eq!(guard.authorize_start(project, owner).await, Ok(()));
    sqlx::query("UPDATE users SET disabled=true WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        guard.authorize_start(project, owner).await,
        Err(ControlError::Disabled)
    );
    let (_directory, pending, counters) = recover_pg(store.clone(), project, owner, true).await;
    let pending = pending.unwrap();
    assert_eq!(
        (
            pending.summary().suspended,
            pending.summary().manual_stop_pending
        ),
        (1, 1)
    );
    let recovered = pending.activate_after_quiescence();
    assert_eq!(
        recovered.enable(owner, project).await,
        Err(ControlError::Disabled)
    );
    assert_eq!(
        recovered
            .start(owner, project, Duration::from_secs(1))
            .await,
        Err(ControlError::Disabled)
    );
    assert_eq!(
        store.load(project, owner).await.unwrap().desired,
        Desired::Enabled,
        "recovery must not rewrite persistent user intent"
    );
    assert_eq!(counters.mutations.load(Ordering::SeqCst), 0);
    drop(recovered);
    sqlx::query("UPDATE users SET disabled=false,banned=true,banned_until=NULL WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        guard.authorize_start(project, owner).await,
        Err(ControlError::Disabled)
    );
    sqlx::query("UPDATE users SET banned_until=now()-interval '1 second' WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(guard.authorize_start(project, owner).await, Ok(()));
    sqlx::query("UPDATE projects SET status='stopped' WHERE id=$1")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        guard.authorize_start(project, owner).await,
        Err(ControlError::AuthorizationUnavailable)
    );
    let (_directory, pending, counters) = recover_pg(store.clone(), project, owner, false).await;
    assert!(matches!(
        pending,
        Err(RecoveryError::Source(
            zawertun_runtime_store::Error::LegacyDrift
        ))
    ));
    assert_eq!(
        counters.inspected.load(Ordering::SeqCst),
        0,
        "validate all PostgreSQL pages before Docker inspection"
    );
    assert_eq!(counters.mutations.load(Ordering::SeqCst), 0);
    pool.close().await;
    assert_eq!(
        guard.authorize_start(project, owner).await,
        Err(ControlError::AuthorizationUnavailable)
    );
    sqlx::query(AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE")))
        .execute(&admin)
        .await
        .unwrap();
    admin.close().await;
}
