#!/bin/bash
set -euo pipefail
umask 077
script_dir=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
usage() { echo 'Usage: restore-migration.sh [--verify|--restore-empty-target] SNAPSHOT' >&2; exit 2; }
(($# == 2)) || usage
operation=$1
snapshot=$(realpath -e -- "$2")
[[ -d "$snapshot" ]] || usage
case "$operation" in
  --verify)
    python3 "$script_dir/migration-verify.py" verify "$snapshot"
    echo 'Migration snapshot verified.'
    exit 0
    ;;
  --restore-empty-target) ;;
  *) usage ;;
esac
[[ $EUID -eq 0 ]] || { echo 'Run restore as root on the prepared empty target' >&2; exit 1; }
[[ "$(stat -c '%u %a' "$snapshot")" == '0 700' ]] || {
  echo 'The snapshot directory must be owned by root with mode 0700' >&2
  exit 1
}
python3 "$script_dir/migration-verify.py" verify "$snapshot"
storage_mode=$(python3 "$script_dir/migration-verify.py" storage-mode "$snapshot")
cd /opt/zawertun-host
[[ -f .env && ! -L .env ]] && cmp --silent .env "$snapshot/.env" || {
  echo 'Install the matching protected .env from the snapshot before restoring' >&2
  exit 1
}
[[ "$(stat -c '%u %a' .env)" == '0 600' ]] || { echo '.env must be root-owned with mode 0600' >&2; exit 1; }
exec 9>/run/zawertun-backup.lock
flock -n 9 || { echo 'A backup or restore is already running' >&2; exit 1; }

clean_target() {
  local conflicts status pattern
  if [[ $storage_mode == account ]]; then
    # Restarting the broker can stop its Docker dependent. Do not disturb
    # unrelated running containers on a target described as empty.
    conflicts=$(docker ps -q)
    [[ -z "$conflicts" ]] || return 1
  fi
  conflicts=$(docker ps -a --format '{{.Names}}' --filter label=com.docker.compose.project=zawertun)
  [[ -z "$conflicts" ]] || return 1
  conflicts=$(docker ps -a --format '{{.Names}}' --filter label=zawertun.project)
  [[ -z "$conflicts" ]] || return 1
  for pattern in zawertun_postgres zh-sshkeys-; do
    conflicts=$(docker volume ls --format '{{.Name}}' --filter "name=$pattern")
    [[ -z "$conflicts" ]] || return 1
  done
  mountpoint -q data/mariadb || return 1
  [[ -S /run/zawertun-storage/storage.sock ]] || return 1
  for directory in data/images data/projects data/archived data/account-images data/accounts data/account-archives; do
    if [[ -e "$directory" ]]; then
      status=$(find "$directory" -mindepth 1 -maxdepth 1 -print -quit) || return 1
      [[ -z "$status" ]] || return 1
    fi
  done
  if [[ -d data/account-meta ]]; then
    status=$(find data/account-meta -mindepth 1 -maxdepth 1 ! -name .writer.lock -print -quit) || return 1
    [[ -z "$status" ]] || return 1
  fi
  [[ ! -e data/.account-migration.pending && ! -L data/.account-migration.pending ]] || return 1
  status=$(find data/mariadb -mindepth 1 -maxdepth 1 ! -name lost+found -print -quit) || return 1
  [[ -z "$status" ]]
}
clean_target || { echo 'Restore requires a prepared, empty target with no application containers or data' >&2; exit 1; }
python3 "$script_dir/migration-verify.py" check-capacity "$snapshot" --installation /opt/zawertun-host
python3 "$script_dir/migration-verify.py" restore-secrets "$snapshot" --installation /opt/zawertun-host
if command -v selinuxenabled >/dev/null && selinuxenabled; then
  # Secret directories may have been recreated after preparation. Apply the
  # installed RHEL policy before any confined application reads their files.
  restorecon -RF data/net2ftp-secrets data/platform-secrets
fi
if systemctl is-active --quiet zawertun-cloudflared.service || systemctl is-active --quiet cloudflared.service; then
  echo 'Stop the target Cloudflare connector before restoring' >&2
  exit 1
fi
project_name=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["name"])')
[[ "$project_name" == zawertun ]] || { echo 'Restore requires the standard Compose project name' >&2; exit 1; }
docker compose build runtime backend caddy

staging=$(mktemp -d data/.restore-XXXXXXXX)
fail() {
  local result=$?
  if ((result)); then
    echo "Restore did not complete. Preserve troubleshooting data in $staging and rebuild a clean target before retrying." >&2
  fi
}
trap fail EXIT

tar --extract --gzip --sparse --no-same-owner --no-same-permissions --file "$snapshot/project-images.tar.gz" --directory "$staging"
image_directory=images
if [[ $storage_mode == account ]]; then
  # This is an empty-target operation, never an in-place migration. Stop the
  # broker before publishing manifests; Docker depends on it and may stop too.
  # There are no application containers at this point (clean_target above).
  systemctl stop zawertun-storage.service
  systemctl is-active --quiet zawertun-storage.service && { echo 'Storage broker did not stop.' >&2; exit 1; }
  tar --extract --gzip --sparse --no-same-owner --no-same-permissions --file "$snapshot/account-storage.tar.gz" --directory "$staging"
  image_directory=account-images
fi
python3 "$script_dir/migration-verify.py" manifest "$snapshot" --images "$staging/$image_directory" > "$staging/runtime.json"
# Verify capacity for the entire logical allocation before reserving sparse image blocks.
python3 - "$staging/$image_directory" <<'PY'
import pathlib
import shutil
import sys
images = pathlib.Path(sys.argv[1])
reserve = 5 * 1024**3
missing = sum(max(0, p.stat().st_size - p.stat().st_blocks * 512) for p in images.glob('*.img'))
if missing + reserve > shutil.disk_usage(images).free:
    sys.exit('Insufficient project-image capacity, including the host disk reserve')
PY
shopt -s nullglob
for image in "$staging/$image_directory"/*.img; do
  fallocate --length "$(stat -c '%s' "$image")" -- "$image"
  chmod 600 "$image"
done
if [[ -f "$snapshot/archived.tar.gz" ]]; then
  tar --extract --gzip --sparse --no-same-owner --no-same-permissions --file "$snapshot/archived.tar.gz" --directory "$staging"
fi

for directory in images archived account-images account-meta account-archives; do
  if [[ -d "$staging/$directory" ]]; then
    install -d -m 700 "data/$directory"
    for artifact in "$staging/$directory"/*; do chmod 600 "$artifact"; mv -n -- "$artifact" "data/$directory/"; done
  fi
done
if [[ $storage_mode == account ]]; then
  # A fresh process reconstructs every bind mount and its private routing map
  # before Docker or any PHP/SFTP writer is allowed to start.
  python3 "$script_dir/configure-storage-policy.py" --env /opt/zawertun-host/.env
  systemctl start zawertun-storage.service
  systemctl is-active --quiet zawertun-storage.service
  curl --silent --show-error --fail --max-time 60 --unix-socket /run/zawertun-storage/storage.sock \
    -H 'Content-Type: application/json' --data-binary '{"op":"health"}' http://localhost/ | \
    python3 -c 'import json,sys; v=json.load(sys.stdin); assert v.get("ok") is True and v.get("storage_mode")=="account" and not v.get("maintenance",False), "Shared storage broker is not ready"'
  systemctl start docker.service
fi
for image in data/images/*.img; do
  id=${image##*/}
  id=${id%.img}
  install -d -m 700 "data/projects/$id"
  curl --silent --show-error --fail --max-time 60 --unix-socket /run/zawertun-storage/storage.sock \
    -H 'Content-Type: application/json' --data-binary "{\"op\":\"usage\",\"id\":\"$id\"}" http://localhost/ >/dev/null
  mountpoint -q "data/projects/$id"
done

docker compose up -d --wait --wait-timeout 180 postgres mariadb
gzip -dc -- "$snapshot/postgres.sql.gz" | docker compose exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 --single-transaction -U zawertun -d zawertun -f - > "$staging/postgres-import.log" 2>&1
project_query=$(python3 "$script_dir/migration-verify.py" project-query "$snapshot")
docker compose exec -T postgres psql -X -At -v ON_ERROR_STOP=1 -U zawertun -d zawertun -c "$project_query" |
  python3 "$script_dir/migration-verify.py" compare-projects "$snapshot"
gzip -dc -- "$snapshot/mariadb.sql.gz" | docker compose exec -T mariadb sh -c \
  'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot' > "$staging/mariadb-import.log" 2>&1
for archive in "$snapshot"/sftp-hostkeys/*.tar.gz; do
  volume=${archive##*/}
  volume=${volume%.tar.gz}
  docker volume create --driver local "$volume" >/dev/null
  directory=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  [[ "$directory" == /* && -d "$directory" && ! -L "$directory" ]]
  tar --extract --gzip --no-same-owner --file "$archive" --directory "$directory"
done

docker compose up -d --wait --wait-timeout 180 runtime
docker compose up -d --no-deps caddy
docker compose run --rm --no-deps -T backend node --import tsx src/restoreRuntime.ts < "$staging/runtime.json"
rm -- "$staging/runtime.json" "$staging/postgres-import.log" "$staging/mariadb-import.log"
for directory in images archived account-images account-meta account-archives; do
  if [[ -d "$staging/$directory" ]]; then rmdir "$staging/$directory"; fi
done
rmdir "$staging"
if [[ -f "$snapshot/operator-config.tar.gz" ]]; then
  echo 'Operator configuration is stored inactive under backups/restored-settings. Review it before activating any connector or backup destination.'
fi
echo 'Migration data restored. Start the stack and validate it on the isolated target before switching traffic.'
