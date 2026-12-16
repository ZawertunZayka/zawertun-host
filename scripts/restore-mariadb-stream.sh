#!/usr/bin/env bash
# Internal helper. stdin is the validated tenant SQL dump, stdout is the
# restored list of tenant schemas. Never pass a source data volume or password.
set -euo pipefail
[[ $# == 1 && $1 =~ ^sha256:[0-9a-f]{64}$ ]] || exit 2
timeout -k 10 180 docker run --pull=never --rm -i --network none --read-only \
  --log-driver none --cap-drop ALL --security-opt=no-new-privileges --pids-limit=64 \
  --cpus=0.5 --memory=512m --memory-swap=512m --user mysql \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777 \
  --tmpfs /var/lib/mysql:rw,noexec,nosuid,nodev,size=1m \
  --entrypoint /bin/bash "$1" -ec '
set -o pipefail
umask 077
cd /tmp
client=(mariadb --no-defaults --protocol=socket --socket=/tmp/isolated.sock -umysql --batch --skip-column-names --local-infile=0)
start() {
  mariadbd --no-defaults --datadir=/tmp/db --socket=/tmp/isolated.sock --pid-file=/tmp/db.pid \
    --skip-networking --skip-log-bin --skip-name-resolve --event-scheduler=OFF \
    --local-infile=0 --innodb-buffer-pool-size=32M --innodb-log-file-size=8M \
    --key-buffer-size=4M --max-connections=10 </dev/null >/tmp/server.log 2>&1 &
  pid=$!
  for _ in {1..120}; do
    kill -0 "$pid" || return 1
    if "${client[@]}" -e "SELECT 1" </dev/null >/dev/null 2>&1; then return; fi
    sleep .25
  done
  return 1
}
stop() {
  "${client[@]}" -e SHUTDOWN </dev/null >/dev/null
  wait "$pid"
}
mariadb-install-db --no-defaults --datadir=/tmp/db --skip-test-db \
  --auth-root-authentication-method=socket --auth-root-socket-user=mysql \
  --innodb-log-file-size=8M --innodb-buffer-pool-size=32M </dev/null >/tmp/install.log 2>&1
start
"${client[@]}" --binary-mode >/tmp/import.log 2>&1
stop
start
"${client[@]}" -e "SHOW DATABASES" | sed -E "/^(information_schema|mysql|performance_schema|sys)$/d"
stop
'
