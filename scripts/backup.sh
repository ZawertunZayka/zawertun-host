#!/bin/bash
set -euo pipefail
cd /opt/zawertun-host
umask 077
exec 9>/run/zawertun-backup.lock
flock -n 9 || { echo "Backup already running" >&2; exit 1; }
stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup_root="backups/daily"
target="$backup_root/$stamp"
mkdir -p "$backup_root"
chmod 700 backups "$backup_root"
mkdir "$target"
chmod 700 "$target"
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
gzip -t "$target/postgres.sql.gz" "$target/mariadb.sql.gz" "$target/projects.tar.gz"
sha256sum -c "$target/SHA256SUMS" >/dev/null
touch "$target/.complete"
chmod 600 "$target/.complete"
# Prune only completed timestamped daily backups; preserve manual/system safety backups.
for old in "$backup_root"/????????T??????Z; do
  [[ -d "$old" && -f "$old/.complete" ]] || continue
  [[ "$(basename "$old")" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
  if find "$old" -maxdepth 0 -type d -mmin +2879 -print -quit | grep -q .; then
    rm -r -- "$old"
  fi
done
printf 'Backup saved: %s\n' "$target"
