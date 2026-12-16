#!/usr/bin/env bash
# No Compose project, bind mounts, real credentials or network. Fixture only.
set -euo pipefail
image=mariadb:11.4@sha256:3142de550b6cd60c30636e2b260eb2f923fe10a5675e88dc86a8ea09eacda8c5
timeout -k 10 180 docker run --pull=never --rm -i --network none --read-only \
  --log-driver none --cap-drop ALL --security-opt=no-new-privileges --pids-limit=64 \
  --cpus=0.5 --memory=512m --memory-swap=512m --user mysql \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777 \
  --tmpfs /var/lib/mysql:rw,noexec,nosuid,nodev,size=1m \
  --entrypoint /bin/bash "$image" -se <<'TRIAL'
set -euo pipefail
umask 077
cd /tmp
client=(mariadb --no-defaults --protocol=socket --socket=/tmp/isolated.sock -umysql --batch --skip-column-names)
start() {
  mariadbd --no-defaults --datadir="$1" --socket=/tmp/isolated.sock --pid-file=/tmp/db.pid \
    --skip-networking --skip-log-bin --skip-name-resolve --event-scheduler=OFF \
    --local-infile=0 --innodb-buffer-pool-size=32M --innodb-log-file-size=8M \
    --key-buffer-size=4M --max-connections=10 </dev/null >/tmp/server.log 2>&1 &
  pid=$!
  for _ in {1..120}; do
    kill -0 "$pid" || { tail -10 /tmp/server.log >&2; return 1; }
    if "${client[@]}" -e 'SELECT 1' >/dev/null 2>&1; then return; fi
    sleep .25
  done
  return 1
}
init() {
  mariadb-install-db --no-defaults --datadir="$1" --skip-test-db \
    --auth-root-authentication-method=socket --auth-root-socket-user=mysql \
    --innodb-log-file-size=8M --innodb-buffer-pool-size=32M </dev/null >/tmp/install.log 2>&1 ||
    { tail -10 /tmp/install.log >&2; return 1; }
  start "$1"
}
stop() {
  "${client[@]}" -e 'SHUTDOWN'
  wait "$pid"
}
init /tmp/source
"${client[@]}" <<'SQL'
CREATE DATABASE p000000000001xschool CHARACTER SET utf8mb4;
CREATE DATABASE p000000000002xschool;
CREATE DATABASE unrelated;
USE p000000000001xschool;
CREATE TABLE entries (id INT PRIMARY KEY, content TEXT);
CREATE TRIGGER normalize BEFORE INSERT ON entries FOR EACH ROW SET NEW.content = TRIM(NEW.content);
INSERT INTO entries VALUES (1,' Łódź ');
CREATE FUNCTION total_rows() RETURNS INT READS SQL DATA RETURN (SELECT COUNT(*) FROM entries);
USE p000000000002xschool;
CREATE TABLE entries (id INT PRIMARY KEY, content VARBINARY(8));
INSERT INTO entries VALUES (1,0x0001FF);
SQL
mariadb-dump --no-defaults --socket=/tmp/isolated.sock -umysql --single-transaction \
  --routines --events --triggers --databases p000000000001xschool p000000000002xschool | gzip >/tmp/tenant.sql.gz
stop
init /tmp/restored
gzip -dc /tmp/tenant.sql.gz | "${client[@]}" --binary-mode
stop
start /tmp/restored
tenant=p000000000001xschool
secret=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
"${client[@]}" <<SQL
CREATE USER IF NOT EXISTS '$tenant'@'%' IDENTIFIED BY '$secret' WITH MAX_USER_CONNECTIONS 5 MAX_QUERIES_PER_HOUR 100000 MAX_STATEMENT_TIME 10;
ALTER USER '$tenant'@'%' IDENTIFIED BY '$secret' WITH MAX_USER_CONNECTIONS 5 MAX_QUERIES_PER_HOUR 100000 MAX_STATEMENT_TIME 10;
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER, CREATE TEMPORARY TABLES, LOCK TABLES, EXECUTE, CREATE VIEW, SHOW VIEW, TRIGGER ON $tenant.* TO '$tenant'@'%';
SQL
reader=(mariadb --no-defaults --protocol=socket --socket=/tmp/isolated.sock -u"$tenant" --batch --skip-column-names)
[[ $(MYSQL_PWD="$secret" "${reader[@]}" -e "SELECT COUNT(*) FROM $tenant.entries") == 1 ]]
[[ $(MYSQL_PWD="$secret" "${reader[@]}" -e 'SELECT @@max_statement_time=10 AND @@max_user_connections=5') == 1 ]]
if MYSQL_PWD="$secret" "${reader[@]}" -e 'SELECT COUNT(*) FROM p000000000002xschool.entries' >/dev/null 2>/tmp/denied; then
  exit 1
fi
grep -q 'ERROR 1142' /tmp/denied
unset secret
result=$("${client[@]}" <<'SQL'
SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name='unrelated';
USE p000000000001xschool;
INSERT INTO entries VALUES (2,' test ');
SELECT total_rows(),HEX(content) FROM entries ORDER BY id;
SELECT HEX(content) FROM p000000000002xschool.entries;
SQL
)
[[ "$result" == $'0\n2\tC581C3B364C5BA\n2\t74657374\n0001FF' ]]
stop
echo 'MariaDB restore passed: two tenant schemas, trigger, function, UTF-8, binary, restart'
TRIAL

# Check the stream adapter used by --with-mariadb independently from the SQL
# fixture above. SQL output must never be treated as a tenant schema.
helper="$(dirname "$0")/../scripts/restore-mariadb-stream.sh"
image_id=$(docker image inspect --format '{{.Id}}' "$image")
restored=$(bash "$helper" "$image_id" <<'SQL'
CREATE DATABASE p000000000001xschool;
CREATE DATABASE p000000000002xschool;
SELECT 'not-a-database';
SQL
)
[[ "$restored" == $'p000000000001xschool\np000000000002xschool' ]]
if printf '%s\n' 'INVALID SQL;' | bash "$helper" "$image_id"; then
  echo 'Broken tenant SQL accepted by restore trial' >&2
  exit 1
fi
echo 'Stream restore accepted the two schemas and rejected invalid SQL.'
