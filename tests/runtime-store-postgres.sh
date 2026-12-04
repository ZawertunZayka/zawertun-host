#!/usr/bin/env bash
# Disposable local PostgreSQL for the experimental Rust desired-state test.
set -euo pipefail

repo=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
bin=${POSTGRES_BIN_DIR:-}
if [[ -n $bin ]]; then
  [[ -x $bin/initdb && -x $bin/pg_ctl && -x $bin/createdb ]] || {
    echo 'POSTGRES_BIN_DIR must contain initdb, pg_ctl and createdb' >&2
    exit 2
  }
else
  for executable in initdb pg_ctl createdb; do
    command -v "$executable" >/dev/null || {
      echo "Missing $executable; set POSTGRES_BIN_DIR to a local PostgreSQL installation" >&2
      exit 2
    }
  done
  bin=$(dirname -- "$(command -v initdb)")
fi

lab=$(mktemp -d -p /tmp zh-runtime-store-XXXXXXXX)
chmod 700 "$lab"
mkdir -m 700 "$lab/socket"
cleanup() {
  "$bin/pg_ctl" -D "$lab/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$lab"
}
trap cleanup EXIT
"$bin/initdb" -D "$lab/data" --auth-local=trust --auth-host=reject --no-locale -E UTF8 > "$lab/initdb.log"
"$bin/pg_ctl" -D "$lab/data" -l "$lab/server.log" \
  -o "-c listen_addresses='' -c unix_socket_directories=$lab/socket -c unix_socket_permissions=0700 -c port=5432 -c max_connections=12" \
  start >/dev/null
"$bin/createdb" -h "$lab/socket" -p 5432 zawertun_runtime_store_test
ZAWERTUN_RUNTIME_STORE_TEST_SOCKET="$lab/socket" \
  ZAWERTUN_RUNTIME_STORE_TEST_PORT=5432 \
  ZAWERTUN_RUNTIME_STORE_TEST_USER="$(id -un)" \
  cargo test --locked --manifest-path "$repo/rust/Cargo.toml" -p zawertun-runtime-store -p zawertun-runtime-inspector --test postgres -- --nocapture
