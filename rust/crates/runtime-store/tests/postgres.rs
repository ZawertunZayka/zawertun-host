//! Runs only against an explicitly selected, disposable local PostgreSQL test DB.
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    AssertSqlSafe, Row,
};
use uuid::Uuid;
use zawertun_runtime_store::{Desired, Error, IntentStore};

#[tokio::test]
async fn desired_state_is_atomic_and_refuses_legacy_drift() {
    let Ok(socket) = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_SOCKET") else {
        eprintln!("skipped: set ZAWERTUN_RUNTIME_STORE_TEST_SOCKET for isolated PostgreSQL");
        return;
    };
    assert!(socket.starts_with("/tmp/") && std::path::Path::new(&socket).is_dir());
    let port: u16 = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_PORT")
        .unwrap_or_else(|_| "5432".into())
        .parse()
        .unwrap();
    let username = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_USER")
        .unwrap_or_else(|_| std::env::var("USER").expect("set test user"));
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
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_database()")
            .fetch_one(&admin)
            .await
            .unwrap(),
        "zawertun_runtime_store_test"
    );
    let schema = format!("runtime_test_{}", Uuid::new_v4().simple());
    // Identifier is derived solely from a UUID generated in this process.
    sqlx::query(AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&admin)
        .await
        .unwrap();
    let options = base.options([("search_path", schema.as_str())]);
    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect_with(options)
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE users(id uuid PRIMARY KEY, disabled boolean NOT NULL DEFAULT false, banned boolean NOT NULL DEFAULT false, banned_until timestamptz); CREATE TABLE projects(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), runtime text NOT NULL, execution_mode text NOT NULL, status text NOT NULL, slug text NOT NULL DEFAULT 'fixture-php', container_id text DEFAULT repeat('a',64), memory_mb integer NOT NULL DEFAULT 128, storage_mb integer NOT NULL DEFAULT 500); CREATE TABLE audit_logs(id uuid PRIMARY KEY, user_id uuid REFERENCES users(id), action text NOT NULL);")
        .execute(&pool).await.unwrap();
    sqlx::raw_sql(include_str!("../migrations/001_create_intents.sql"))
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
    assert_eq!(store.load(project, owner).await, Err(Error::NeedsBootstrap));
    assert_eq!(store.load(project, outsider).await, Err(Error::NotFound));
    let php = zawertun_runtime_store::php::PhpSnapshotStore::new(pool.clone());
    assert_eq!(
        php.snapshot(300).await,
        Err(zawertun_runtime_store::php::PhpSnapshotError::NeedsBootstrap)
    );
    let initial = store.bootstrap(project, owner).await.unwrap();
    assert_eq!(initial.desired, Desired::Enabled);
    assert!(initial.eligible);
    let snapshot = php.snapshot(300).await.unwrap();
    assert_eq!(snapshot.len(), 1);
    assert_eq!(snapshot[0].intent, initial);
    assert_eq!(snapshot[0].memory_mib, 128);
    assert_eq!(snapshot[0].storage_mib, 500);
    assert_eq!(format!("{:?}", snapshot[0]), "PhpRecord(<redacted>)");
    php.revalidate(&snapshot, 300).await.unwrap();
    assert_eq!(
        php.snapshot(0).await,
        Err(zawertun_runtime_store::php::PhpSnapshotError::InvalidLimit)
    );
    // Legacy observation remains usable without the new private relation.
    use zawertun_runtime_store::php::PhpSnapshotError as PhpError;
    assert_eq!(php.approved_snapshot(1).await, Err(PhpError::Database));
    assert_eq!(
        php.approved_project(project, owner).await,
        Err(PhpError::Database)
    );
    php.revalidate(&snapshot, 1).await.unwrap();
    // Execute the actual additive production DDL, not a second schema recipe.
    let source = include_str!("../../../../apps/backend/src/runtimeConfiguration.ts");
    let migration = source
        .split_once("export const runtimeConfigurationMigration=`\n")
        .expect("production migration start")
        .1
        .split_once("\n`;")
        .expect("production migration end")
        .0;
    sqlx::raw_sql(migration).execute(&pool).await.unwrap();
    assert_eq!(php.approved_snapshot(0).await, Err(PhpError::InvalidLimit));
    assert_eq!(
        php.approved_snapshot(301).await,
        Err(PhpError::InvalidLimit)
    );
    assert_eq!(php.approved_snapshot(1).await, Err(PhpError::NeedsRecovery));
    assert_eq!(
        php.approved_project(project, owner).await,
        Err(PhpError::NeedsRecovery)
    );
    assert_eq!(php.approved_project(project, outsider).await, Ok(None));
    assert_eq!(php.approved_project(Uuid::new_v4(), owner).await, Ok(None));
    let generation = Uuid::new_v4();
    sqlx::query("INSERT INTO project_runtime_configuration(project_id,owner_id,generation,state,start_requested,expected_runtime,expected_slug,expected_memory_mb,expected_nano_cpus,expected_pids_limit,expected_image_id,expected_network_id,applied_runtime,applied_slug,applied_memory_mb,applied_nano_cpus,applied_pids_limit,applied_image_id,applied_network_id,container_id) VALUES($1,$2,$3,'applied',true,'php','fixture-php',128,250000000,64,'sha256:'||repeat('b',64),repeat('c',64),'php','fixture-php',128,250000000,64,'sha256:'||repeat('b',64),repeat('c',64),repeat('a',64))")
        .bind(project).bind(owner).bind(generation).execute(&pool).await.unwrap();
    let approved = php.approved_snapshot(1).await.unwrap();
    assert_eq!(approved.len(), 1);
    assert_eq!(approved[0].project, snapshot[0]);
    assert_eq!(approved[0].generation, generation);
    assert_eq!(approved[0].image_id, format!("sha256:{}", "b".repeat(64)));
    assert_eq!(approved[0].network_id, "c".repeat(64));
    assert_eq!(approved[0].nano_cpus, 250_000_000);
    assert_eq!(approved[0].pids_limit, 64);
    assert_eq!(
        format!("{:?}", approved[0]),
        "ApprovedPhpRecord(<redacted>)"
    );
    php.revalidate_approved(&approved, 1).await.unwrap();
    assert_eq!(
        php.approved_project(project, owner).await.unwrap(),
        Some(approved[0].clone())
    );
    for state in ["pending", "uncertain"] {
        sqlx::query("UPDATE project_runtime_configuration SET state=$1")
            .bind(state)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(php.approved_snapshot(1).await, Err(PhpError::NeedsRecovery));
        assert_eq!(
            php.approved_project(project, owner).await,
            Err(PhpError::NeedsRecovery)
        );
    }
    sqlx::query("UPDATE project_runtime_configuration SET state='applied'")
        .execute(&pool)
        .await
        .unwrap();
    for (mutation, reset) in [
        ("UPDATE projects SET slug='different-slug'", "UPDATE projects SET slug='fixture-php'"),
        ("UPDATE projects SET memory_mb=64", "UPDATE projects SET memory_mb=128"),
        ("UPDATE projects SET container_id=repeat('d',64)", "UPDATE projects SET container_id=repeat('a',64)"),
        ("UPDATE project_runtime_configuration SET expected_runtime='static',applied_runtime='static'", "UPDATE project_runtime_configuration SET expected_runtime='php',applied_runtime='php'"),
    ] {
        sqlx::raw_sql(mutation).execute(&pool).await.unwrap();
        assert_eq!(php.approved_snapshot(1).await, Err(PhpError::InvalidPolicy), "{mutation}");
        assert_eq!(php.approved_project(project, owner).await, Err(PhpError::InvalidPolicy), "{mutation}");
        sqlx::raw_sql(reset).execute(&pool).await.unwrap();
    }
    sqlx::query("UPDATE project_runtime_configuration SET generation=$1")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(php.approved_snapshot(1).await, Err(PhpError::InvalidPolicy));
    sqlx::query("UPDATE project_runtime_configuration SET generation=$1")
        .bind(generation)
        .execute(&pool)
        .await
        .unwrap();
    let over_capacity = Uuid::new_v4();
    sqlx::query("INSERT INTO projects(id,user_id,runtime,execution_mode,status,container_id) VALUES($1,$2,'php','docker','stopped',repeat('d',64))")
        .bind(over_capacity).bind(owner).execute(&pool).await.unwrap();
    assert_eq!(php.approved_snapshot(1).await, Err(PhpError::Capacity));
    // An unrelated missing bootstrap, pending policy or invalid project cannot
    // block admission of this already approved target. Global recovery stays
    // strict and continues to report each broken fleet state.
    assert_eq!(
        php.approved_project(project, owner).await.unwrap(),
        Some(approved[0].clone())
    );
    assert_eq!(
        php.approved_snapshot(2).await,
        Err(PhpError::NeedsBootstrap)
    );
    store.bootstrap(over_capacity, owner).await.unwrap();
    sqlx::query("INSERT INTO project_runtime_configuration(project_id,owner_id,generation,state,start_requested,expected_runtime,expected_slug,expected_memory_mb,expected_nano_cpus,expected_pids_limit,expected_image_id,expected_network_id) VALUES($1,$2,$3,'pending',false,'php','fixture-php',128,250000000,64,'sha256:'||repeat('b',64),repeat('e',64))")
        .bind(over_capacity).bind(owner).bind(Uuid::new_v4()).execute(&pool).await.unwrap();
    assert_eq!(php.approved_snapshot(2).await, Err(PhpError::NeedsRecovery));
    assert_eq!(
        php.approved_project(over_capacity, owner).await,
        Err(PhpError::NeedsRecovery)
    );
    assert_eq!(
        php.approved_project(project, owner).await.unwrap(),
        Some(approved[0].clone())
    );
    sqlx::query("UPDATE projects SET memory_mb=0 WHERE id=$1")
        .bind(over_capacity)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(php.approved_snapshot(2).await, Err(PhpError::InvalidPolicy));
    assert_eq!(
        php.approved_project(over_capacity, owner).await,
        Err(PhpError::InvalidPolicy)
    );
    assert_eq!(
        php.approved_project(project, owner).await.unwrap(),
        Some(approved[0].clone())
    );
    sqlx::query("UPDATE projects SET memory_mb=128,runtime='static' WHERE id=$1")
        .bind(over_capacity)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(php.approved_snapshot(2).await, Err(PhpError::NeedsRecovery));
    assert_eq!(
        php.approved_project(over_capacity, owner).await,
        Err(PhpError::NeedsRecovery)
    );
    assert_eq!(
        php.approved_project(project, owner).await.unwrap(),
        Some(approved[0].clone())
    );
    sqlx::query("DELETE FROM projects WHERE id=$1")
        .bind(over_capacity)
        .execute(&pool)
        .await
        .unwrap();
    let unchanged_at: String = sqlx::query_scalar(
        "SELECT updated_at::text FROM project_runtime_configuration WHERE project_id=$1",
    )
    .bind(project)
    .fetch_one(&pool)
    .await
    .unwrap();
    let audit_before: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_logs")
        .fetch_one(&pool)
        .await
        .unwrap();
    let mut blocker = pool.begin().await.unwrap();
    sqlx::query("LOCK TABLE projects IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let blocked = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        php.approved_project(project, owner),
    )
    .await
    .expect("targeted query must honor its bounded database lock timeout");
    assert_eq!(blocked, Err(PhpError::Database));
    blocker.rollback().await.unwrap();
    assert_eq!(
        php.approved_project(project, owner).await.unwrap(),
        Some(approved[0].clone())
    );
    assert_eq!(
        sqlx::query_scalar::<_, String>(
            "SELECT updated_at::text FROM project_runtime_configuration WHERE project_id=$1"
        )
        .bind(project)
        .fetch_one(&pool)
        .await
        .unwrap(),
        unchanged_at
    );
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM audit_logs")
            .fetch_one(&pool)
            .await
            .unwrap(),
        audit_before
    );
    sqlx::query("UPDATE project_runtime_configuration SET owner_id=$1")
        .bind(outsider)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(php.approved_snapshot(1).await, Err(PhpError::InvalidPolicy));
    sqlx::query("UPDATE project_runtime_configuration SET owner_id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    for (mutation, reset) in [
        ("UPDATE project_runtime_configuration SET expected_image_id='sha256:'||repeat('e',64),applied_image_id='sha256:'||repeat('e',64)", "UPDATE project_runtime_configuration SET expected_image_id='sha256:'||repeat('b',64),applied_image_id='sha256:'||repeat('b',64)"),
        ("UPDATE project_runtime_configuration SET expected_network_id=repeat('e',64),applied_network_id=repeat('e',64)", "UPDATE project_runtime_configuration SET expected_network_id=repeat('c',64),applied_network_id=repeat('c',64)"),
        ("UPDATE project_runtime_configuration SET expected_nano_cpus=200000000,applied_nano_cpus=200000000", "UPDATE project_runtime_configuration SET expected_nano_cpus=250000000,applied_nano_cpus=250000000"),
        ("UPDATE project_runtime_configuration SET expected_pids_limit=32,applied_pids_limit=32", "UPDATE project_runtime_configuration SET expected_pids_limit=64,applied_pids_limit=64"),
        ("UPDATE project_runtime_configuration SET restore_mode=true,start_requested=false", "UPDATE project_runtime_configuration SET restore_mode=false,start_requested=true"),
    ] {
        sqlx::raw_sql(mutation).execute(&pool).await.unwrap();
        assert_eq!(php.revalidate_approved(&approved, 1).await, Err(PhpError::Changed), "{mutation}");
        sqlx::raw_sql(reset).execute(&pool).await.unwrap();
    }
    sqlx::query("UPDATE project_runtime_configuration SET generation=$1")
        .bind(Uuid::new_v4())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        php.revalidate_approved(&approved, 1).await,
        Err(PhpError::Changed)
    );
    sqlx::query("UPDATE project_runtime_configuration SET generation=$1")
        .bind(generation)
        .execute(&pool)
        .await
        .unwrap();
    php.revalidate_approved(&approved, 1).await.unwrap();
    assert_eq!(
        store.bootstrap(project, owner).await,
        Err(Error::StaleVersion)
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
    assert_eq!(stopped.version.revision, initial.version.revision + 1);
    assert_eq!(
        php.revalidate(&snapshot, 300).await,
        Err(zawertun_runtime_store::php::PhpSnapshotError::Changed)
    );
    assert_eq!(php.snapshot(300).await.unwrap()[0].intent, stopped);
    // Provisioning's historical start flag is not today's desired state.
    assert_eq!(
        php.approved_snapshot(1).await.unwrap()[0].project.intent,
        stopped
    );
    assert_eq!(
        php.revalidate_approved(&approved, 1).await,
        Err(PhpError::Changed)
    );
    // Snapshot metadata never silently drops blocked or corrupt records.
    sqlx::query("UPDATE users SET disabled=true WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert!(!php.snapshot(300).await.unwrap()[0].intent.eligible);
    assert!(
        !php.approved_snapshot(1).await.unwrap()[0]
            .project
            .intent
            .eligible
    );
    assert!(
        !php.approved_project(project, owner)
            .await
            .unwrap()
            .unwrap()
            .project
            .intent
            .eligible
    );
    sqlx::query("UPDATE users SET disabled=false WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE projects SET memory_mb=0 WHERE id=$1")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        php.snapshot(300).await,
        Err(zawertun_runtime_store::php::PhpSnapshotError::InvalidPolicy)
    );
    sqlx::query("UPDATE projects SET memory_mb=128,container_id='short' WHERE id=$1")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        php.snapshot(300).await,
        Err(zawertun_runtime_store::php::PhpSnapshotError::InvalidPolicy)
    );
    sqlx::query(
        "UPDATE projects SET container_id=repeat('a',64),execution_mode='static' WHERE id=$1",
    )
    .bind(project)
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(
        php.snapshot(300).await,
        Err(zawertun_runtime_store::php::PhpSnapshotError::NeedsRecovery)
    );
    sqlx::query("UPDATE projects SET execution_mode='docker' WHERE id=$1")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    php.snapshot(300).await.unwrap();

    assert_eq!(
        store
            .set_desired(project, owner, owner, initial.version, Desired::Enabled)
            .await,
        Err(Error::StaleVersion)
    );
    let unchanged = store
        .set_desired(
            project,
            owner,
            owner,
            stopped.version,
            Desired::ManualStopped,
        )
        .await
        .unwrap();
    assert_eq!(unchanged.version, stopped.version);
    sqlx::query("UPDATE users SET banned=true WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        store
            .set_desired(project, owner, owner, stopped.version, Desired::Enabled)
            .await,
        Err(Error::AccountBlocked)
    );
    sqlx::query("UPDATE users SET banned=false WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    let (a, b) = tokio::join!(
        store.set_desired(project, owner, owner, stopped.version, Desired::Enabled),
        store.set_desired(project, owner, owner, stopped.version, Desired::Enabled)
    );
    assert!(matches!(
        (&a, &b),
        (Ok(_), Err(Error::StaleVersion)) | (Err(Error::StaleVersion), Ok(_))
    ));
    let enabled = store.load(project, owner).await.unwrap();
    assert_eq!(enabled.desired, Desired::Enabled);
    let status: String = sqlx::query("SELECT status FROM projects WHERE id=$1")
        .bind(project)
        .fetch_one(&pool)
        .await
        .unwrap()
        .get("status");
    assert_eq!(status, "running");
    let audit_count: i64 = sqlx::query_scalar("SELECT count(*) FROM audit_logs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(audit_count, 2);
    assert_eq!(
        store.recovery_page(Uuid::nil(), 0).await,
        Err(Error::InvalidPageSize)
    );
    for _ in 0..299 {
        let account = Uuid::new_v4();
        let site = Uuid::new_v4();
        sqlx::query("INSERT INTO users(id) VALUES ($1)")
            .bind(account)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("INSERT INTO projects(id,user_id,runtime,execution_mode,status) VALUES ($1,$2,'php','docker','stopped')")
            .bind(site).bind(account).execute(&pool).await.unwrap();
        store.bootstrap(site, account).await.unwrap();
    }
    let mut cursor = Uuid::nil();
    let mut recovered = Vec::new();
    loop {
        let page = store.recovery_page(cursor, 37).await.unwrap();
        if page.is_empty() {
            break;
        }
        cursor = page.last().unwrap().project;
        recovered.extend(page);
    }
    assert_eq!(recovered.len(), 300);
    store.verify_recovery(&recovered).await.unwrap();
    assert_eq!(
        store.verify_recovery(&recovered[1..]).await,
        Err(Error::StaleVersion)
    );
    let mut stale = recovered.clone();
    stale[0].version.revision += 1;
    assert_eq!(
        store.verify_recovery(&stale).await,
        Err(Error::StaleVersion)
    );
    sqlx::query("UPDATE users SET disabled=NOT disabled WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        store.verify_recovery(&recovered).await,
        Err(Error::StaleVersion)
    );
    sqlx::query("UPDATE users SET disabled=NOT disabled WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    store.verify_recovery(&recovered).await.unwrap();
    assert!(recovered
        .windows(2)
        .all(|pair| pair[0].project < pair[1].project));
    assert_eq!(
        recovered
            .iter()
            .filter(|intent| intent.desired == Desired::Enabled)
            .count(),
        1
    );
    sqlx::query("UPDATE projects SET status='stopped' WHERE id=$1")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.load(project, owner).await, Err(Error::LegacyDrift));
    assert_eq!(
        store
            .set_desired(
                project,
                owner,
                owner,
                enabled.version,
                Desired::ManualStopped
            )
            .await,
        Err(Error::LegacyDrift)
    );
    let position = recovered
        .iter()
        .position(|intent| intent.project == project)
        .unwrap();
    let before = if position == 0 {
        Uuid::nil()
    } else {
        recovered[position - 1].project
    };
    assert_eq!(
        store.recovery_page(before, 1).await,
        Err(Error::LegacyDrift)
    );
    pool.close().await;
    sqlx::query(AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE")))
        .execute(&admin)
        .await
        .unwrap();
    admin.close().await;
}

#[tokio::test]
async fn native_sftp_snapshot_is_bounded_consistent_and_redacted() {
    use zawertun_runtime_store::sftp::{SftpSnapshotError as SftpError, SftpSnapshotStore};
    let Ok(socket) = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_SOCKET") else {
        eprintln!("skipped: set ZAWERTUN_RUNTIME_STORE_TEST_SOCKET for isolated PostgreSQL");
        return;
    };
    assert!(socket.starts_with("/tmp/") && std::path::Path::new(&socket).is_dir());
    let port: u16 = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_PORT")
        .unwrap_or_else(|_| "5432".into())
        .parse()
        .unwrap();
    let username = std::env::var("ZAWERTUN_RUNTIME_STORE_TEST_USER")
        .unwrap_or_else(|_| std::env::var("USER").expect("set test user"));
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
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT current_database()")
            .fetch_one(&admin)
            .await
            .unwrap(),
        "zawertun_runtime_store_test"
    );
    let schema = format!("sftp_snapshot_{}", Uuid::new_v4().simple());
    sqlx::query(AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&admin)
        .await
        .unwrap();
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect_with(base.options([("search_path", schema.as_str())]))
        .await
        .unwrap();
    sqlx::raw_sql("CREATE TABLE users(id uuid PRIMARY KEY,disabled boolean NOT NULL DEFAULT false,banned boolean NOT NULL DEFAULT false,banned_until timestamptz); CREATE TABLE projects(id uuid PRIMARY KEY,user_id uuid,runtime text NOT NULL DEFAULT 'php',execution_mode text NOT NULL DEFAULT 'docker',status text NOT NULL DEFAULT 'running',sftp_port integer DEFAULT 22001); CREATE TABLE project_sftp_configuration(project_id uuid PRIMARY KEY,owner_id uuid,generation uuid NOT NULL,state text NOT NULL DEFAULT 'applied',restore_mode boolean NOT NULL DEFAULT false,desired_public_key text DEFAULT 'ssh-ed25519 AAAA fixture-public',expected_image_id text,network_name text DEFAULT 'zawertun-sftp',expected_network_id text,applied_public_key text DEFAULT 'ssh-ed25519 AAAA fixture-public',applied_image_id text,applied_network_name text DEFAULT 'zawertun-sftp',applied_network_id text,container_id text,port integer DEFAULT 22001);").execute(&pool).await.unwrap();
    let owner = Uuid::new_v4();
    let other = Uuid::new_v4();
    let project = Uuid::new_v4();
    let generation = Uuid::new_v4();
    sqlx::query("INSERT INTO users(id) VALUES($1),($2)")
        .bind(owner)
        .bind(other)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO projects(id,user_id) VALUES($1,$2)")
        .bind(project)
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO project_sftp_configuration(project_id,owner_id,generation,expected_image_id,applied_image_id,expected_network_id,applied_network_id,container_id) VALUES($1,$2,$3,$4,$4,$5,$5,$6)").bind(project).bind(owner).bind(generation).bind(format!("sha256:{}", "a".repeat(64))).bind("b".repeat(64)).bind("c".repeat(64)).execute(&pool).await.unwrap();
    let store = SftpSnapshotStore::new(pool.clone());
    assert_eq!(store.snapshot(0).await, Err(SftpError::InvalidLimit));
    assert_eq!(store.snapshot(301).await, Err(SftpError::InvalidLimit));
    let initial = store.snapshot(1).await.unwrap();
    assert_eq!(initial.len(), 1);
    assert_eq!(initial[0].project, project);
    assert_eq!(initial[0].owner, owner);
    assert_eq!(initial[0].generation, generation);
    assert!(initial[0].eligible);
    assert_eq!(initial[0].port, 22001);
    assert!(!format!("{:?}", initial).contains("fixture-public"));
    assert!(!format!("{:?}", initial).contains(&owner.to_string()));
    store.revalidate(&initial, 1).await.unwrap();
    // Missing policy is not an empty/clean inventory, even without Docker.
    let legacy = Uuid::new_v4();
    sqlx::query("INSERT INTO projects(id,user_id,sftp_port) VALUES($1,$2,22099)")
        .bind(legacy)
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(2).await, Err(SftpError::NeedsRecovery));
    sqlx::query("DELETE FROM projects WHERE id=$1")
        .bind(legacy)
        .execute(&pool)
        .await
        .unwrap();
    // Nil UUIDs cannot be trusted identities even when all joins agree.
    sqlx::query("UPDATE project_sftp_configuration SET generation=$1")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(1).await, Err(SftpError::InvalidPolicy));
    sqlx::query("UPDATE project_sftp_configuration SET generation=$1")
        .bind(generation)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE projects SET id=$1")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET project_id=$1")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(1).await, Err(SftpError::InvalidPolicy));
    sqlx::query("UPDATE projects SET id=$1")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET project_id=$1")
        .bind(project)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO users(id) VALUES($1)")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE projects SET user_id=$1")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET owner_id=$1")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(1).await, Err(SftpError::InvalidPolicy));
    sqlx::query("UPDATE projects SET user_id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET owner_id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM users WHERE id=$1")
        .bind(Uuid::nil())
        .execute(&pool)
        .await
        .unwrap();
    store.revalidate(&initial, 1).await.unwrap();
    sqlx::query("UPDATE users SET disabled=true WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert!(!store.snapshot(1).await.unwrap()[0].eligible);
    assert_eq!(store.revalidate(&initial, 1).await, Err(SftpError::Changed));
    sqlx::query("UPDATE users SET disabled=false,banned=true,banned_until=NULL WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert!(!store.snapshot(1).await.unwrap()[0].eligible);
    sqlx::query("UPDATE users SET banned_until=now()-interval '1 second' WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    assert!(store.snapshot(1).await.unwrap()[0].eligible);
    sqlx::query("UPDATE users SET banned=false WHERE id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    for state in ["pending", "uncertain"] {
        sqlx::query("UPDATE project_sftp_configuration SET state=$1")
            .bind(state)
            .execute(&pool)
            .await
            .unwrap();
        assert_eq!(store.snapshot(1).await, Err(SftpError::NeedsRecovery));
    }
    sqlx::query("UPDATE project_sftp_configuration SET state='applied'")
        .execute(&pool)
        .await
        .unwrap();
    for (mutation, reset) in [
        ("UPDATE projects SET sftp_port=22002", "UPDATE projects SET sftp_port=22001"),
        ("UPDATE projects SET runtime='node'", "UPDATE projects SET runtime='php'"),
        ("UPDATE projects SET execution_mode='static'", "UPDATE projects SET execution_mode='docker'"),
        ("UPDATE projects SET status='deleting'", "UPDATE projects SET status='running'"),
        ("UPDATE project_sftp_configuration SET applied_public_key='ssh-ed25519 BBBB changed'", "UPDATE project_sftp_configuration SET applied_public_key=desired_public_key"),
        ("UPDATE project_sftp_configuration SET desired_public_key=E'ssh-ed25519 AAAA\\ncontrol'", "UPDATE project_sftp_configuration SET desired_public_key=applied_public_key"),
        ("UPDATE project_sftp_configuration SET applied_image_id='bad'", "UPDATE project_sftp_configuration SET applied_image_id=expected_image_id"),
        ("UPDATE project_sftp_configuration SET expected_image_id='bad'", "UPDATE project_sftp_configuration SET expected_image_id=applied_image_id"),
        ("UPDATE project_sftp_configuration SET applied_network_id='bad'", "UPDATE project_sftp_configuration SET applied_network_id=expected_network_id"),
        ("UPDATE project_sftp_configuration SET expected_network_id='bad'", "UPDATE project_sftp_configuration SET expected_network_id=applied_network_id"),
        ("UPDATE project_sftp_configuration SET network_name='host'", "UPDATE project_sftp_configuration SET network_name=applied_network_name"),
        ("UPDATE project_sftp_configuration SET applied_network_name='zawertun-egress'", "UPDATE project_sftp_configuration SET applied_network_name=network_name"),
        ("UPDATE project_sftp_configuration SET container_id=NULL", "UPDATE project_sftp_configuration SET container_id=repeat('c',64)"),
        ("UPDATE project_sftp_configuration SET port=80", "UPDATE project_sftp_configuration SET port=22001"),
    ] {sqlx::raw_sql(mutation).execute(&pool).await.unwrap();assert_eq!(store.snapshot(1).await, Err(SftpError::InvalidPolicy), "{mutation}");sqlx::raw_sql(reset).execute(&pool).await.unwrap();}
    sqlx::query("UPDATE projects SET user_id=$1")
        .bind(other)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(1).await, Err(SftpError::InvalidPolicy));
    sqlx::query("UPDATE projects SET user_id=$1")
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET generation=$1")
        .bind(Uuid::new_v4())
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.revalidate(&initial, 1).await, Err(SftpError::Changed));
    let another = Uuid::new_v4();
    sqlx::query("INSERT INTO projects(id,user_id,sftp_port) VALUES($1,$2,22002)")
        .bind(another)
        .bind(owner)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO project_sftp_configuration SELECT $1,owner_id,$2,state,restore_mode,desired_public_key,expected_image_id,network_name,expected_network_id,applied_public_key,applied_image_id,applied_network_name,applied_network_id,repeat('d',64),22002 FROM project_sftp_configuration").bind(another).bind(Uuid::new_v4()).execute(&pool).await.unwrap();
    assert_eq!(store.snapshot(1).await, Err(SftpError::Capacity));
    assert_eq!(store.snapshot(2).await.unwrap().len(), 2);
    sqlx::query("UPDATE projects SET sftp_port=22001 WHERE id=$1")
        .bind(another)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET port=22001 WHERE project_id=$1")
        .bind(another)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(2).await, Err(SftpError::InvalidPolicy));
    sqlx::query("UPDATE projects SET sftp_port=22002 WHERE id=$1")
        .bind(another)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET port=22002 WHERE project_id=$1")
        .bind(another)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE project_sftp_configuration SET container_id=repeat('c',64)")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(2).await, Err(SftpError::InvalidPolicy));
    sqlx::query("DELETE FROM projects WHERE id=$1")
        .bind(another)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.snapshot(2).await, Err(SftpError::InvalidPolicy));
    pool.close().await;
    sqlx::query(AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE")))
        .execute(&admin)
        .await
        .unwrap();
    admin.close().await;
}

#[tokio::test]
async fn approved_target_rejects_nil_identity_before_database_acquisition() {
    use zawertun_runtime_store::php::{PhpSnapshotError, PhpSnapshotStore};
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect_lazy("postgresql://unused@127.0.0.1:1/unreachable")
        .unwrap();
    let store = PhpSnapshotStore::new(pool.clone());
    for (project, owner) in [(Uuid::nil(), Uuid::new_v4()), (Uuid::new_v4(), Uuid::nil())] {
        let result = tokio::time::timeout(
            std::time::Duration::from_millis(100),
            store.approved_project(project, owner),
        )
        .await
        .unwrap();
        assert_eq!(result, Err(PhpSnapshotError::InvalidPolicy));
    }
    assert_eq!(pool.size(), 0);
    pool.close().await;
}
