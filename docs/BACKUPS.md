# Backup and restore

The `zawertun-backup.timer` systemd timer runs `/opt/zawertun-host/scripts/backup.sh` daily at 03:00 UTC and catches up after downtime. Automatic snapshots are stored in `/opt/zawertun-host/backups/daily/<UTC timestamp>`; only completed automatic snapshots older than 48 hours are removed. Manual and system safety backups elsewhere under `backups/` are not touched.

Each snapshot contains PostgreSQL, MariaDB, every project file tree, SFTP host keys, `.env` for credential recovery, and the Compose file. The script briefly stops the backend, phpMyAdmin and currently running project/SFTP containers to get a consistent file snapshot, then restarts only containers that were running before the backup. This means a short nightly service interruption. Concurrent backups are prevented by `flock`. Backup files are root-only; they contain secrets and must be copied encrypted off-server for protection against disk/server loss.

Run one manually: `/opt/zawertun-host/scripts/backup.sh`.
Check schedule: `systemctl list-timers zawertun-backup.timer`.
Check last result: `systemctl status zawertun-backup.service` and `journalctl -u zawertun-backup.service`.
Check a snapshot: `cd /opt/zawertun-host/backups/daily/<timestamp> && sha256sum -c SHA256SUMS && gzip -t postgres.sql.gz mariadb.sql.gz projects.tar.gz`.

Restore requires a maintenance window and an operator-selected backup. Do not blindly restore over live data:
1. Stop backend, phpMyAdmin, all project and SFTP containers. Preserve current data/images and `.env` separately.
2. Restore matching `.env` securely. Start shared DBs. Restore PostgreSQL SQL with `psql -U zawertun -d zawertun`; on an empty replacement database, pipe `gzip -dc postgres.sql.gz` into `docker compose exec -T postgres psql -U zawertun -d zawertun`.
3. Restore MariaDB dump through `docker compose exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot'`. Dumps contain grants and credentials, never put them in Git.
4. Recreate each project filesystem with the same UUID and size using the storage broker, then extract the corresponding project directory as root preserving uid 1000. Do not extract an untrusted tar archive. Restore archives onto mounted project filesystems, never an unmounted placeholder directory.
5. A full replacement host needs runtime containers/networks recreated from project rows; this release does not automate disaster recovery. For a same-host data rollback keep the existing container metadata.
6. Start previous projects and backend; test health, PHP routing, login, ownership and database grants.

SFTP host-key volumes are included in the `sftp-hostkeys/` directory. Restore each archive into its matching root-owned `zh-sshkeys-*` Docker volume to preserve host fingerprints. Test restoration on an isolated spare environment before relying on this as production disaster recovery.
