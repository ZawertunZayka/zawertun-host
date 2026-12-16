#!/usr/bin/env bash
set -euo pipefail
# Run from the trusted Compose directory. Only local database image IDs are reused.
if (( $# > 1 )) || [[ $# == 1 && $1 != --with-mariadb ]]; then
  echo 'Usage: restore-postgres-trial.sh [--with-mariadb]' >&2
  exit 2
fi
# The SQL stream goes to a private, disposable PostgreSQL cluster on tmpfs.
script_dir=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
umask 077
exec 8</run/zawertun-backup.lock
flock -sn 8
b=$(find backups/daily -mindepth 1 -maxdepth 1 -type d -name '20*T*Z' |sort|tail -1)
[[ -n "$b" && ! -L "$b" ]]
pg=$(docker compose ps -q postgres)
image=$(docker inspect --format '{{.Image}}' "$pg")
[[ "$image" =~ ^sha256:[0-9a-f]{64}$ ]]
if [[ ${1:-} == --with-mariadb ]]; then
  db=$(docker compose ps -q mariadb)
  maria_image=$(docker inspect --format '{{.Image}}' "$db")
  [[ "$maria_image" =~ ^sha256:[0-9a-f]{64}$ ]]
fi
cd "$b"
python3 "$script_dir/migration-verify.py" verify .
project_query=$(python3 "$script_dir/migration-verify.py" project-query .)
echo 'users|projects|databases|unvalidated_constraints'
expected=$(gzip -dc postgres.sql.gz | timeout -k 10 120 docker run --pull=never --rm -i --network none --read-only --log-driver none --cap-drop ALL --security-opt=no-new-privileges --pids-limit=48 --cpus=0.5 --memory=384m --memory-swap=384m --user postgres --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777 --tmpfs /var/lib/postgresql/data:rw,noexec,nosuid,nodev,size=1m --entrypoint /bin/sh "$image" -ec '
umask 077
export PGDATA=/tmp/pg PGHOST=/tmp PGUSER=zawertun PGDATABASE=zawertun
initdb --no-locale -E UTF8 --auth-local=trust --auth-host=reject -U zawertun -D "$PGDATA" >/dev/null
pg_ctl -D "$PGDATA" -l /tmp/start.log -o "-c listen_addresses= -k /tmp -c shared_buffers=16MB -c max_connections=10" -w start >/dev/null
createdb -T template0 zawertun
if ! psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f - >/tmp/import.log 2>&1; then
  echo "import failed"; grep -Eo "psql:[^:]+:[0-9]+: (ERROR|FATAL)" /tmp/import.log |tail -2; exit 1
fi
pg_ctl -D "$PGDATA" -l /tmp/start.log -w restart >/dev/null
psql -X -At -v ON_ERROR_STOP=1 -c "select (select count(*) from users),(select count(*) from projects),(select count(*) from databases),(select count(*) from pg_constraint where not convalidated);" >&2
test "$(psql -X -At -v ON_ERROR_STOP=1 -c "select count(*) from pg_constraint where not convalidated")" = 0
psql -X -At -v ON_ERROR_STOP=1 -c "$1"
if [ "$2" = --with-mariadb ]; then
  psql -X -At -v ON_ERROR_STOP=1 -c "select db_name from public.databases"
fi
pg_ctl -D "$PGDATA" -m fast -w stop >/dev/null
' sh "$project_query" "${1:-}" | {
  IFS= read -r -n 1048577 projects || exit 1
  printf '%s\n' "$projects" | python3 "$script_dir/migration-verify.py" compare-projects . >&2 || exit 1
  python3 "$script_dir/migration-verify.py" validate-database-names - | LC_ALL=C sort
})
if [[ ${1:-} == --with-mariadb ]]; then
  actual=$(gzip -dc mariadb.sql.gz | bash "$script_dir/restore-mariadb-stream.sh" "$maria_image" |
    python3 "$script_dir/migration-verify.py" validate-database-names - | LC_ALL=C sort)
  [[ $expected == "$actual" ]] || { echo 'Tenant database inventory mismatch' >&2; exit 1; }
  echo 'Verified MariaDB tenant schema inventory after isolated restart.'
fi
