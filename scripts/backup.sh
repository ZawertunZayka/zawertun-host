#!/bin/bash
set -euo pipefail
cd /opt/zawertun-host
umask 077
exec 9>/run/zawertun-backup.lock
flock -n 9 || { echo "Backup already running" >&2; exit 1; }
stamp=$(date -u +%Y%m%dT%H%M%SZ)
target="backups/$stamp"
mkdir -p "$target"
# Stop mutators for a consistent snapshot. Restart only containers that were running.
mapfile -t running < <(docker ps --filter label=zawertun.project --format '{{.ID}}')
restore() { docker compose start backend phpmyadmin >/dev/null; if ((${#running[@]})); then docker start "${running[@]}" >/dev/null; fi; }
trap restore EXIT
docker compose stop backend phpmyadmin >/dev/null
if ((${#running[@]})); then docker stop -t 10 "${running[@]}" >/dev/null; fi
docker compose exec -T postgres pg_dump -U zawertun zawertun | gzip > "$target/postgres.sql.gz"
docker compose exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-dump -uroot --all-databases --single-transaction --routines --events --triggers' | gzip > "$target/mariadb.sql.gz"
# Snapshot files rather than mounted image contents; never dereference user symlinks.
tar --numeric-owner -czf "$target/projects.tar.gz" -C data projects
mkdir "$target/sftp-hostkeys"
while read -r volume; do
  [ -n "$volume" ] || continue
  location=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  tar -czf "$target/sftp-hostkeys/$volume.tar.gz" -C "$location" .
done < <(docker volume ls --format '{{.Name}}' --filter name=zh-sshkeys-)
cp .env "$target/.env"
cp docker-compose.yml "$target/"
sha256sum "$target"/*.gz > "$target/SHA256SUMS"
printf 'Backup saved: %s\n' "$target"
