#!/bin/bash
set -euo pipefail
cd /opt/zawertun-host
umask 077
exec 9>/run/zawertun-backup.lock
flock -n 9 || { echo "Backup already running" >&2; exit 1; }

backup_root=${ZAWERTUN_BACKUP_DIR:-backups/daily}
retention=${ZAWERTUN_BACKUP_DAYS:-7}
[[ "$retention" =~ ^[1-9][0-9]{0,2}$ ]] || { echo "Invalid local retention" >&2; exit 2; }
if [[ -n ${RESTIC_REPOSITORY:-} ]]; then
  command -v restic >/dev/null
  restic cat config >/dev/null
fi

stamp=$(date -u +%Y%m%dT%H%M%SZ)
install -d -m 700 "$backup_root"
backup_root=$(realpath "$backup_root")
target="$backup_root/$stamp"
[[ ! -e "$target" ]] || { echo "Snapshot already exists" >&2; exit 1; }
staging=$(mktemp -d "$backup_root/.partial-$stamp-XXXXXXXX")
running=()
services=()

resume() {
  local error=0
  if (("${#running[@]}")); then docker start "${running[@]}" >/dev/null || error=1; fi
  if (("${#services[@]}")); then docker compose start "${services[@]}" >/dev/null || error=1; fi
  return "$error"
}
paused=false
cleanup() {
  local result=$?
  trap - EXIT
  if "$paused"; then resume || result=1; fi
  if [[ -d "$staging" ]]; then rm -rf -- "$staging"; fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
running_output=$(docker ps --filter label=zawertun.project --format '{{.ID}}')
running=()
if [[ -n "$running_output" ]]; then mapfile -t running <<< "$running_output"; fi
running_services=$(docker compose ps --status running --services)
services=()
for service in backend phpmyadmin telegram-bot; do
  if grep -Fxq "$service" <<< "$running_services"; then services+=("$service"); fi
done
# Adminer also has database write access. Stop it if it was running.
if grep -Fxq adminer <<< "$running_services"; then services+=(adminer); fi

paused=true
if (("${#services[@]}")); then docker compose stop "${services[@]}" >/dev/null; fi
if (("${#running[@]}")); then docker stop -t 10 "${running[@]}" >/dev/null; fi

docker compose exec -T postgres pg_dump -U zawertun zawertun | gzip > "$staging/postgres.sql.gz"
docker compose exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-dump -uroot --all-databases --single-transaction --routines --events --triggers' | gzip > "$staging/mariadb.sql.gz"
# Archive project files without dereferencing links. Keep deleted images separately.
tar --numeric-owner -czf "$staging/projects.tar.gz" -C data projects
if [[ -d data/archived ]]; then
  tar --sparse --numeric-owner -czf "$staging/archived.tar.gz" -C data archived
fi
mkdir "$staging/sftp-hostkeys"
volumes=$(docker volume ls --format '{{.Name}}' --filter name=zh-sshkeys-)
while read -r volume; do
  [[ "$volume" =~ ^zh-sshkeys-[0-9a-f-]{36}$ ]] || continue
  location=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  tar -czf "$staging/sftp-hostkeys/$volume.tar.gz" -C "$location" .
done <<< "$volumes"
install -m 600 .env "$staging/.env"
cp docker-compose.yml "$staging/"
if git rev-parse --verify HEAD > "$staging/SOURCE_REVISION" 2>/dev/null; then :;
else rm -- "$staging/SOURCE_REVISION"; fi
resume
paused=false

(
  cd "$staging"
  find . -type f -name '*.gz' -print0 | xargs -0 gzip -t --
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum -- > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
  touch .complete
)
mv -T -- "$staging" "$target"
if [[ -n ${RESTIC_REPOSITORY:-} ]]; then
  restic backup --tag zawertun-host -- "$target"
fi

for directory in "$backup_root"/????????T??????Z; do
  [[ -d "$directory" && ! -L "$directory" && -f "$directory/.complete" ]] || continue
  [[ "${directory##*/}" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
  if [[ -n $(find "$directory" -maxdepth 0 -mtime "+$((retention-1))" -print -quit) ]]; then
    rm -r -- "$directory"
  fi
done
printf 'Backup saved: %s\n' "$target"
