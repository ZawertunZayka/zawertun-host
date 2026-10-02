# Backup and restore

Run as server administrator: `/opt/zawertun-host/scripts/backup.sh`.
The script briefly stops backend and running project/SFTP containers, dumps PostgreSQL and MariaDB, archives project files without following symlinks, and saves `.env` for credential decryption. It restarts only previously running containers. phpMyAdmin is also stopped during the maintenance window. Concurrent backups are prevented by flock. Archives contain secrets: mode 0700 directory, 0600 files; copy encrypted off-server. No automated cleanup is enabled.

Optional cron, after reviewing timing and offsite capacity:
`0 3 * * * /opt/zawertun-host/scripts/backup.sh >> /opt/zawertun-host/backups/backup.log 2>&1`

Check a backup: from its directory, `sha256sum -c SHA256SUMS`; `gzip -t postgres.sql.gz mariadb.sql.gz projects.tar.gz`.

Restore requires a maintenance window and an operator-selected backup. Do not blindly restore over live data:
1. Stop backend, phpMyAdmin, all project and SFTP containers. Preserve current data/images and `.env` separately.
2. Restore matching `.env` securely. Start shared DBs. Restore PostgreSQL SQL with `psql -U zawertun -d zawertun`; on an empty replacement database, pipe `gzip -dc postgres.sql.gz` into `docker compose exec -T postgres psql -U zawertun -d zawertun`.
3. Restore MariaDB dump through `docker compose exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot'`. Dumps contain grants and credentials, never put them in Git.
4. Recreate each project filesystem with the same UUID and size using the storage broker, then extract the corresponding project directory as root preserving uid 1000. Do not extract an untrusted tar archive. Restore archives onto mounted project filesystems, never an unmounted placeholder directory.
5. A full replacement host needs runtime containers/networks recreated from project rows; this release does not automate disaster recovery. For a same-host data rollback keep the existing container metadata.
6. Start previous projects and backend; test health, PHP routing, login, ownership and database grants.

SFTP host-key volumes are included in the `sftp-hostkeys/` directory. Restore each archive into its matching root-owned `zh-sshkeys-*` Docker volume to preserve host fingerprints. Test restoration on an isolated spare environment before relying on this as production disaster recovery.
