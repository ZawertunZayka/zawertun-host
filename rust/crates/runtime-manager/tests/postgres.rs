//! Explicit disposable PostgreSQL only; no production URL is accepted.
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    AssertSqlSafe,
};
use std::time::Duration;
use uuid::Uuid;
use zawertun_runtime_inspector::{
    control::ControlError,
    intent::{PostgresStartGuard, StartGuard},
};
use zawertun_runtime_store::{Desired, IntentStore};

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
    let stopped = store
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
