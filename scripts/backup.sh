#!/bin/bash
set -euo pipefail
script_dir=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
cd /opt/zawertun-host
umask 077
write_artifact() { python3 "$script_dir/migration-verify.py" write-artifact "$1"; }
migration=false
hold_source=false
if [[ ${1:-} == --migration ]]; then
  migration=true
  shift
fi
if [[ ${1:-} == --keep-source-stopped ]] && "$migration"; then
  hold_source=true
  shift
fi
if (($#)); then
  echo 'Usage: backup.sh [--migration [--keep-source-stopped]]' >&2
  exit 2
fi
exec 9>/run/zawertun-backup.lock
flock -n 9 || { echo "Backup already running" >&2; exit 1; }
storage_mode=$(python3 "$script_dir/migration-verify.py" storage-mode /opt/zawertun-host)
[[ ! -e data/.account-migration.pending && ! -L data/.account-migration.pending ]] || {
  echo 'Finish the pending account storage migration before creating a backup.' >&2
  exit 1
}

backup_root=${ZAWERTUN_BACKUP_DIR:-backups/daily}
retention=${ZAWERTUN_BACKUP_DAYS:-7}
if "$migration"; then
  # The daily retention job must never prune the handoff snapshot.
  backup_root=${ZAWERTUN_MIGRATION_DIR:-backups/migration}
fi
for tool in fsfreeze findmnt losetup python3; do
  command -v "$tool" >/dev/null || { echo "Missing command: $tool" >&2; exit 1; }
done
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
  local error=0 health state
  if (("${#running[@]}")); then docker start "${running[@]}" >/dev/null || error=1; fi
  if (("${#services[@]}")); then
    docker compose --profile '*' up -d --wait --wait-timeout 180 "${services[@]}" >/dev/null || error=1
  fi
  if printf '%s\n' "${services[@]}" | grep -Fxq backend; then
    health=
    for _ in {1..180}; do
      health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' zh-backend 2>/dev/null || true)
      [[ $health == healthy ]] && break
      sleep 1
    done
    if [[ $health != healthy ]]; then
      echo 'Backend did not become healthy after backup; the proxy may still be unavailable.' >&2
      error=1
    else
      state=$(docker inspect --format '{{.State.Status}}' zh-caddy 2>/dev/null || true)
      if [[ $state == running ]]; then docker kill --signal=USR1 zh-caddy >/dev/null || error=1; fi
    fi
  fi
  return "$error"
}
paused=false
frozen=()
thaw() {
  local error=0 project
  local retry=()
  for project in "${frozen[@]}"; do
    if ! fsfreeze --unfreeze "$project"; then
      retry+=("$project")
      error=1
    fi
  done
  frozen=("${retry[@]}")
  return "$error"
}
cleanup() {
  local result=$?
  trap - EXIT
  if [[ -e "$staging/.account-thaw-failed" ]]; then
    echo "Account filesystem recovery required. Services remain stopped; preserve $staging." >&2
    exit 1
  fi
  if thaw; then
    if "$paused"; then resume || result=1; fi
  else
    echo 'Could not thaw all project filesystems. Services remain stopped.' >&2
    result=1
  fi
  if [[ -d "$staging" ]]; then rm -rf -- "$staging"; fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
running_services=$(docker compose --profile '*' ps --status running --services)
services=()
for service in backend phpmyadmin telegram-bot; do
  if grep -Fxq "$service" <<< "$running_services"; then services+=("$service"); fi
done
if [[ $storage_mode == account ]] && grep -Fxq runtime <<< "$running_services"; then services+=(runtime); fi
# Adminer also has database write access. Stop it if it was running.
if grep -Fxq adminer <<< "$running_services"; then services+=(adminer); fi

paused=true
if (("${#services[@]}")); then docker compose --profile '*' stop "${services[@]}" >/dev/null; fi
printf '%s\n' "${services[@]}" > "$staging/active-services.txt"
docker ps -a --filter label=zawertun.project --format '{{.Names}} {{.State}}' > "$staging/runtime-state.txt"
while read -r name _state; do
  if [[ "$name" =~ ^zh-sftp-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]]; then
    docker inspect --format '{{json .Mounts}}' "$name" |
      python3 "$script_dir/migration-verify.py" check-sftp-mounts "${name#zh-sftp-}"
  fi
done < "$staging/runtime-state.txt"
project_inventory="SELECT coalesce(json_agg(json_build_object('id',id,'storage_mb',storage_mb,'execution_mode',execution_mode,'status',status)),'[]') FROM projects"
if [[ $storage_mode == account ]]; then
  project_inventory="SELECT coalesce(json_agg(json_build_object('id',id,'owner_id',user_id,'storage_mb',storage_mb,'execution_mode',execution_mode,'status',status)),'[]') FROM projects"
fi
docker compose exec -T postgres psql -X -A -t -v ON_ERROR_STOP=1 -U zawertun -d zawertun -c "$project_inventory" \
  > "$staging/project-state.json"
running_output=$(docker ps --filter label=zawertun.project --format '{{.ID}}')
if [[ -n "$running_output" ]]; then mapfile -t running <<< "$running_output"; fi
if (("${#running[@]}")); then docker stop -t 10 "${running[@]}" >/dev/null; fi

pg_options=(--no-owner --no-acl)
# The application recreates service-role grants after restore. The fresh target has no source roles.
docker compose exec -T postgres pg_dump -U zawertun "${pg_options[@]}" zawertun | gzip | write_artifact "$staging/postgres.sql.gz"
# Do not migrate MariaDB's mysql schema. It contains installation-local root
# and healthcheck credentials; importing it on a new host breaks that host's
# healthcheck and can replace its operator password. Tenant account passwords
# are already stored encrypted in PostgreSQL and are recreated during restore.
if ! tenant_output=$(docker compose exec -T postgres psql -X -At -U zawertun -d zawertun -c 'select db_name from databases order by db_name'); then
  echo 'Could not inventory tenant MariaDB databases.' >&2
  exit 1
fi
tenant_output=$(printf '%s' "$tenant_output" | python3 "$script_dir/migration-verify.py" validate-database-names -)
tenant_databases=()
if [[ -n $tenant_output ]]; then mapfile -t tenant_databases <<< "$tenant_output"; fi
if (("${#tenant_databases[@]}")); then
  docker compose exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb-dump -uroot --single-transaction --routines --events --triggers --databases "$@"' sh "${tenant_databases[@]}" |
    gzip | write_artifact "$staging/mariadb.sql.gz"
else
  printf '%s\n' '-- No tenant MariaDB databases in this snapshot.' | gzip | write_artifact "$staging/mariadb.sql.gz"
fi
shopt -s nullglob
images=(data/images/*.img)
if [[ $storage_mode == account ]]; then
  ((${#images[@]} == 0)) || { echo 'Shared storage must not contain legacy active project images.' >&2; exit 1; }
  python3 "$script_dir/migration-verify.py" capture-account-storage "$staging" --installation /opt/zawertun-host
fi
for image in "${images[@]}"; do
  id=${image##*/}
  id=${id%.img}
  [[ "$id" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ ]] || { echo "Invalid project image: $id" >&2; exit 1; }
  project="data/projects/$id"
  if ! read -r device filesystem < <(findmnt -nro SOURCE,FSTYPE --mountpoint "$(realpath "$project")"); then
    echo "Project image is not mounted: $id" >&2
    exit 1
  fi
  [[ "$filesystem" == ext4 && "$device" =~ ^/dev/loop[0-9]+$ ]] || { echo "Project image is not mounted: $id" >&2; exit 1; }
  [[ "$(losetup -nO BACK-FILE "$device")" == "$(realpath "$image")" ]] || { echo "Unexpected project backing file: $id" >&2; exit 1; }
  # Track the mount before the syscall so an interrupt immediately after freezing can thaw it.
  frozen+=("$project")
  fsfreeze --freeze "$project"
done
tar --sparse --numeric-owner -czf - -C data images | write_artifact "$staging/project-images.tar.gz"
thaw
if [[ -d data/archived ]]; then
  tar --sparse --numeric-owner -czf - -C data archived | write_artifact "$staging/archived.tar.gz"
fi
mkdir "$staging/sftp-hostkeys"
volumes=$(docker volume ls --format '{{.Name}}' --filter name=zh-sshkeys-)
while read -r volume; do
  [[ "$volume" =~ ^zh-sshkeys-[0-9a-f-]{36}$ ]] || continue
  location=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  tar -czf - -C "$location" . | write_artifact "$staging/sftp-hostkeys/$volume.tar.gz"
done <<< "$volumes"
install -m 600 .env "$staging/.env"
python3 "$script_dir/migration-verify.py" capture-secrets "$staging" --installation /opt/zawertun-host
cp docker-compose.yml "$staging/"
if git rev-parse --verify HEAD > "$staging/SOURCE_REVISION" 2>/dev/null; then :;
else rm -- "$staging/SOURCE_REVISION"; fi
if ! "$hold_source"; then
  resume
  paused=false
fi

(
  cd "$staging"
  find . -type f -name '*.gz' -print0 | xargs -0 gzip -t --
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum -- > SHA256SUMS
  sha256sum -c SHA256SUMS >/dev/null
  python3 "$script_dir/migration-verify.py" check-content .
  touch .complete
)
mv -T -- "$staging" "$target"
if [[ -n ${RESTIC_REPOSITORY:-} ]]; then
  restic backup --tag zawertun-host -- "$target"
fi

if "$hold_source"; then
  paused=false
  echo 'Backend, database consoles, bot and previously running project containers remain stopped.'
fi
if "$migration"; then
  printf 'Migration backup saved: %s\n' "$target"
  exit 0
fi
for directory in "$backup_root"/????????T??????Z; do
  [[ -d "$directory" && ! -L "$directory" && -f "$directory/.complete" ]] || continue
  [[ "${directory##*/}" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
  if [[ -n $(find "$directory" -maxdepth 0 -mtime "+$((retention-1))" -print -quit) ]]; then
    rm -r -- "$directory"
  fi
done
printf 'Backup saved: %s\n' "$target"
