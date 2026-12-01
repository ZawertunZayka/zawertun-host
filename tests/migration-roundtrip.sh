#!/bin/bash
set -euo pipefail
umask 077
[[ ${ZSTI_DISPOSABLE_VM:-} == true && $EUID -eq 0 && -f /run/zsti-disposable-vm ]] || {
  echo 'Run only in the explicitly marked disposable ZSTI infrastructure VM.' >&2
  exit 1
}
cd /opt/zawertun-host
[[ $(docker compose ps --status running --services | wc -l) -ge 5 ]]
users=$(docker compose exec -T postgres psql -X -At -U zawertun -d zawertun -c 'select count(*) from users')
[[ "$users" == 0 ]] || { echo 'Fixture requires an empty platform database.' >&2; exit 1; }
[[ -z $(docker ps -a --filter label=zawertun.project --format '{{.ID}}') ]] || {
  echo 'Fixture requires no existing project containers.' >&2
  exit 1
}
[[ -z $(find data/images data/projects -mindepth 1 -maxdepth 1 -print -quit) ]] || {
  echo 'Fixture requires empty project-image and mount directories.' >&2
  exit 1
}
install -d -m 700 /var/lib/zawertun-test-evidence
fixture_dir=$(mktemp -d /var/lib/zawertun-test-evidence/migration-XXXXXXXX)
printf '%s\n' "$fixture_dir" > /run/zsti-migration-roundtrip-directory
ssh-keygen -q -t ed25519 -N '' -f "$fixture_dir/client-key"
ssh-keygen -q -t ed25519 -N '' -f "$fixture_dir/client-key-b"
install -d -m 700 data/platform-secrets
head -c 32 /dev/urandom | base64 > data/platform-secrets/microsoft-client-secret
chmod 600 data/platform-secrets/microsoft-client-secret
# This is a local synthetic value. The fixture never contacts Microsoft.
python3 - <<'PYENV'
from pathlib import Path
p=Path('.env');s=p.read_text()
s=s.replace('MICROSOFT_CLIENT_SECRET_FILE=\n','MICROSOFT_CLIENT_SECRET_FILE=/run/zawertun-secrets/microsoft-client-secret\n')
p.write_text(s)
PYENV
cp .env "$fixture_dir/source.env"
export ZSTI_FIXTURE_PUBLIC_KEY
ZSTI_FIXTURE_PUBLIC_KEY=$(cat "$fixture_dir/client-key.pub")
export ZSTI_FIXTURE_PUBLIC_KEY_B
ZSTI_FIXTURE_PUBLIC_KEY_B=$(cat "$fixture_dir/client-key-b.pub")
export ZSTI_FIXTURE_PASSWORD
ZSTI_FIXTURE_PASSWORD=$(head -c 24 /dev/urandom | base64)
docker compose exec -T -e ZSTI_FIXTURE_PUBLIC_KEY -e ZSTI_FIXTURE_PUBLIC_KEY_B -e ZSTI_FIXTURE_PASSWORD backend node --import tsx --input-type=module - <<'JS'
import {randomUUID,randomBytes} from 'node:crypto';
import argon2 from 'argon2';
import {db,sql,maria,encrypt} from './src/db.ts';
import {config} from './src/config.ts';
import {CURRENT_TERMS_VERSION} from './src/terms.ts';
import {projects,users,databases,domains,project_members} from './src/schema.ts';
import {createRuntime,setupSftp} from './src/runtime.ts';
import {storage} from './src/storage.ts';
const [{count}]=await sql`select count(*)::int as count from users`;
if(count!==0)throw new Error('Fixture requires an empty platform database');
if(config.AUTH_MODE!=='legacy')throw new Error('The local-login migration fixture requires legacy mode');
const password_hash=await argon2.hash(process.env.ZSTI_FIXTURE_PASSWORD);
const profile={password_hash,email_verified:true,terms_version:CURRENT_TERMS_VERSION,terms_accepted_at:new Date()};
const owner=randomUUID(),member=randomUUID(),project=randomUUID(),staticProject=randomUUID();
const p={id:project,user_id:owner,name:'Synthetic PHP fixture',slug:'migration-fixture-php',runtime:'php',execution_mode:'docker',status:'running',memory_mb:64,storage_mb:64,packages:'[]'};
const staticRow={...p,id:staticProject,name:'Synthetic static fixture',slug:'migration-fixture-static',runtime:'static',execution_mode:'static'};
const dockerStatic={...p,id:randomUUID(),user_id:member,name:'Synthetic Docker static fixture',slug:'migration-fixture-docker-static',runtime:'static'};
await db.insert(users).values([
 {id:owner,username:'migration_owner',email:'migration-owner@example.test',...profile},
 {id:member,username:'migration_member',email:'migration-member@example.test',...profile},
]);
await db.insert(projects).values([p,staticRow,dockerStatic]);
await db.insert(project_members).values({project_id:project,user_id:member,permissions:{files:true,terminal:false}});
await sql`insert into microsoft_identities(tenant_id,object_id,user_id) values(${randomUUID()},${randomUUID()},${owner})`;
await sql`insert into platform_settings(key,value) values('migration-fixture','preserved') on conflict(key) do update set value=excluded.value`;
for(const row of [p,staticRow,dockerStatic]){
 await storage({op:'allocate',id:row.id,size:64});
 await storage({op:'write',id:row.id,path:row.runtime==='php'?'index.php':'index.html',content:'synthetic-project-content-'+row.id});
 await db.insert(domains).values({id:randomUUID(),project_id:row.id,hostname:row.slug+'.zawertun.com',verified:true});
}
await createRuntime(p);
await setupSftp(p,process.env.ZSTI_FIXTURE_PUBLIC_KEY);
await createRuntime(dockerStatic);
await setupSftp(dockerStatic,process.env.ZSTI_FIXTURE_PUBLIC_KEY_B);
const dbName='p'+project.replaceAll('-','').slice(0,12)+'xfixture';
const dbPassword=randomBytes(24).toString('hex');
await maria.query('CREATE DATABASE ??',[dbName]);
await maria.query('CREATE USER ?@\'%\' IDENTIFIED BY ?',[dbName,dbPassword]);
await maria.query('GRANT SELECT, INSERT ON ??.* TO ?@\'%\'',[dbName,dbName]);
await maria.query('CREATE TABLE ??.sample (id int primary key, content varchar(64))',[dbName]);
await maria.query("INSERT INTO ??.sample VALUES(1,'synthetic-migration-row')",[dbName]);
await db.insert(databases).values({id:randomUUID(),project_id:project,db_name:dbName,db_user:dbName,encrypted_password:encrypt(dbPassword)});
await maria.end();
await sql.end();
JS
# Compare all application rows using a deterministic database-only representation.
query="select json_build_object('users',(select json_agg(row_to_json(t) order by id) from users t),'projects',(select json_agg(row_to_json(t) order by id) from projects t),'members',(select json_agg(row_to_json(t) order by project_id,user_id) from project_members t),'domains',(select json_agg(row_to_json(t) order by id) from domains t),'databases',(select json_agg(row_to_json(t) order by id) from databases t),'identities',(select json_agg(row_to_json(t) order by user_id) from microsoft_identities t),'settings',(select json_agg(row_to_json(t) order by key) from platform_settings t))"
docker compose exec -T postgres psql -X -At -U zawertun -d zawertun -c "$query" > "$fixture_dir/source-records.json"
# Container IDs are intentionally re-created. Exclude only that physical identifier from the comparison.
python3 - "$fixture_dir/source-records.json" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);data=json.loads(p.read_text())
for row in data['projects']:row.pop('container_id',None)
p.write_text(json.dumps(data,sort_keys=True))
PY
find data/projects -type f ! -path '*/lost+found/*' -exec sha256sum {} + | sort > "$fixture_dir/source-files.sha256"
volumes=$(docker volume ls --format '{{.Name}}' --filter name=zh-sshkeys-)
[[ $(wc -w <<< "$volumes") == 2 ]]
install -d -m 700 "$fixture_dir/source-hostkeys"
for volume in $volumes; do
  directory=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  for attempt in {1..30}; do
    [[ -s "$directory/ssh_host_ed25519_key" ]] && break
    sleep 1
  done
  printf '%s %s\n' "$volume" "$(sha256sum "$directory/ssh_host_ed25519_key" | cut -d ' ' -f 1)" >> "$fixture_dir/source-hostkeys.sha256"
  cp "$directory/ssh_host_ed25519_key.pub" "$fixture_dir/source-hostkeys/$volume.pub"
done
sort -o "$fixture_dir/source-hostkeys.sha256" "$fixture_dir/source-hostkeys.sha256"
[[ $(cut -d ' ' -f 2 "$fixture_dir/source-hostkeys.sha256" | sort -u | wc -l) == 2 ]]
# Interrupt immediately after the first real freeze. The EXIT trap must thaw and resume the source.
install -d -m 700 "$fixture_dir/freeze-tools"
cat > "$fixture_dir/freeze-tools/fsfreeze" <<'FREEZE'
#!/bin/bash
set -euo pipefail
if [[ $1 == --freeze && ! -f "$ZSTI_FREEZE_EVIDENCE/frozen" ]]; then
  "$ZSTI_REAL_FSFREEZE" "$@"
  touch "$ZSTI_FREEZE_EVIDENCE/frozen"
  kill -TERM "$PPID"
elif [[ $1 == --unfreeze ]]; then
  "$ZSTI_REAL_FSFREEZE" "$@"
  touch "$ZSTI_FREEZE_EVIDENCE/thawed"
else
  exec "$ZSTI_REAL_FSFREEZE" "$@"
fi
FREEZE
chmod 700 "$fixture_dir/freeze-tools/fsfreeze"
real_fsfreeze=$(command -v fsfreeze)
if PATH="$fixture_dir/freeze-tools:$PATH" ZSTI_REAL_FSFREEZE="$real_fsfreeze" \
  ZSTI_FREEZE_EVIDENCE="$fixture_dir" ZAWERTUN_MIGRATION_DIR="$fixture_dir/interrupted" \
  bash scripts/backup.sh --migration; then
  echo 'Interrupted backup unexpectedly succeeded.' >&2
  exit 1
fi
[[ -f "$fixture_dir/frozen" && -f "$fixture_dir/thawed" ]]
timeout 10 touch "$(find data/projects -mindepth 1 -maxdepth 1 -type d | head -1)/.unfreeze-check"
find data/projects -name .unfreeze-check -delete
[[ $(docker ps --filter label=zawertun.project --format '{{.ID}}' | wc -l) == 4 ]]
curl --insecure --silent --show-error --fail --retry 20 --retry-all-errors --retry-delay 1 \
  https://localhost:8443/api/health >/dev/null
printf '%s\n' 'PASS interrupted migration thaws filesystems and resumes source services'
# Use a small, isolated filesystem to exercise a real out-of-budget backup.
# This must fail before filling the target and must resume the source again.
(
  small_image="$fixture_dir/backup-capacity-test.img"
  small_mount="$fixture_dir/backup-capacity-test"
  truncate -s 64M "$small_image"
  mkfs.ext4 -q -F "$small_image"
  install -d -m 700 "$small_mount"
  mount -o loop,nodev,nosuid,noexec "$small_image" "$small_mount"
  trap 'umount "$small_mount"' EXIT
  if ZAWERTUN_MIGRATION_DIR="$small_mount" bash scripts/backup.sh --migration > "$fixture_dir/disk-reserve.log" 2>&1; then
    echo 'Backup unexpectedly ignored the target disk reserve.' >&2
    exit 1
  fi
  grep -Fq 'preserve the host disk reserve' "$fixture_dir/disk-reserve.log"
  [[ -z $(find "$small_mount" -mindepth 1 -maxdepth 1 -name '.partial-*' -print -quit) ]]
  [[ $(docker ps --filter label=zawertun.project --format '{{.ID}}' | wc -l) == 4 ]]
  curl --insecure --silent --show-error --fail --retry 20 --retry-all-errors --retry-delay 1 \
    https://localhost:8443/api/health >/dev/null
)
rm -- "$fixture_dir/backup-capacity-test.img"
rmdir "$fixture_dir/backup-capacity-test"
printf '%s\n' 'PASS insufficient backup capacity preserves the reserve and resumes source services'
ZAWERTUN_BACKUP_DIR="$fixture_dir/daily" bash scripts/backup.sh
daily_snapshot=$(find "$fixture_dir/daily" -mindepth 1 -maxdepth 1 -type d | head -1)
bash scripts/restore-migration.sh --verify "$daily_snapshot"
[[ -f "$daily_snapshot/project-images.tar.gz" && -f "$daily_snapshot/runtime-state.txt" ]]
printf '%s\n' 'PASS automatic daily backup uses the verified full-restore format'
ZAWERTUN_MIGRATION_DIR="$fixture_dir/snapshots" bash scripts/backup.sh --migration --keep-source-stopped
snapshot=$(find "$fixture_dir/snapshots" -mindepth 1 -maxdepth 1 -type d | head -1)
bash scripts/restore-migration.sh --verify "$snapshot"

# Retire only synthetic source resources on this marked disposable VM.
while read -r name; do
  [[ $name == zh-p-* || $name == zh-sftp-* ]] || exit 1
  docker rm -f "$name" >/dev/null
done < <(docker ps -a --filter label=zawertun.project --format '{{.Names}}')
docker compose --profile '*' down --volumes
for volume in $volumes; do docker volume rm "$volume" >/dev/null; done
while read -r network; do docker network rm "$network" >/dev/null; done < <(docker network ls --filter label=zawertun.project --format '{{.Name}}')
systemctl stop zawertun-storage.service
for mount in data/projects/* data/mariadb; do
  if mountpoint -q "$mount"; then umount "$mount"; fi
done
mv data "$fixture_dir/source-data"
install -d -m 700 data data/images data/projects data/platform-secrets data/net2ftp-secrets
systemctl start zawertun-storage.service
systemctl start docker.service
bash scripts/restore-migration.sh --restore-empty-target "$snapshot"
# The operator completes startup only after checking the restored state.
docker compose exec -T postgres psql -X -At -U zawertun -d zawertun -c "$query" > "$fixture_dir/restored-records.json"
python3 - "$fixture_dir/restored-records.json" <<'PY'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);data=json.loads(p.read_text())
for row in data['projects']:row.pop('container_id',None)
p.write_text(json.dumps(data,sort_keys=True))
PY
cmp "$fixture_dir/source-records.json" "$fixture_dir/restored-records.json"
sha256sum -c "$fixture_dir/source-files.sha256"
for volume in $volumes; do
  directory=$(docker volume inspect --format '{{.Mountpoint}}' "$volume")
  printf '%s %s\n' "$volume" "$(sha256sum "$directory/ssh_host_ed25519_key" | cut -d ' ' -f 1)" >> "$fixture_dir/restored-hostkeys.sha256"
done
sort -o "$fixture_dir/restored-hostkeys.sha256" "$fixture_dir/restored-hostkeys.sha256"
cmp "$fixture_dir/source-hostkeys.sha256" "$fixture_dir/restored-hostkeys.sha256"
cmp "$fixture_dir/source-data/platform-secrets/microsoft-client-secret" data/platform-secrets/microsoft-client-secret
cmp "$fixture_dir/source.env" .env
if command -v selinuxenabled >/dev/null && selinuxenabled; then
  matchpathcon -V /opt/zawertun-host/data/platform-secrets/microsoft-client-secret
  matchpathcon -V /opt/zawertun-host/data/net2ftp-secrets
fi
# Check that MariaDB retained the user's data and narrowed grants.
db_name=$(docker compose exec -T postgres psql -X -At -U zawertun -d zawertun -c 'select db_name from databases limit 1')
docker compose exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -N -uroot "$1" -e "select content from sample where id=1"' -- "$db_name" | grep -Fxq synthetic-migration-row
docker compose exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -N -uroot -e "select max_user_connections,max_questions from mysql.user where user='"'"'$1'"'"' and host='"'"'%'"'"'"' -- "$db_name" | grep -Fqx $'5\t100000'
docker compose run --rm --no-deps -T backend node --import tsx --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import {sql,decrypt} from './src/db.ts';
const [database]=await sql`select db_name,db_user,encrypted_password from databases limit 1`;
const connection=await mysql.createConnection({host:'mariadb',database:database.db_name,
 user:database.db_user,password:decrypt(database.encrypted_password)});
try{
 const [rows]=await connection.query('SELECT content FROM sample WHERE id=1');
 assert.equal(rows[0].content,'synthetic-migration-row');
 await assert.rejects(connection.query('SELECT * FROM mysql.user'));
}finally{
 await connection.end();
 await sql.end();
}
JS
docker compose up -d --wait --wait-timeout 180
for kind in php static docker-static; do
  project_slug=migration-fixture-$kind
  project_id=$(docker compose exec -T postgres psql -X -At -U zawertun -d zawertun \
    -c "select id from projects where slug='$project_slug'")
  if [[ $kind == php ]]; then entry=index.php; else entry=index.html; fi
  curl --silent --show-error --fail --max-time 10 --retry 20 --retry-all-errors --retry-delay 1 \
    -H "Host: $project_slug.zawertun.com" http://127.0.0.1/ > "$fixture_dir/restored-http-$kind"
  cmp "$fixture_dir/restored-http-$kind" "data/projects/$project_id/$entry"
  printf 'PASS restored %s HTTP routing serves the original project content\n' "$kind"
done
for kind in php docker-static; do
  project_slug=migration-fixture-$kind
  read -r project_id sftp_port < <(docker compose exec -T postgres psql -X -At -F ' ' -U zawertun -d zawertun \
    -c "select id,sftp_port from projects where slug='$project_slug'")
  [[ "$sftp_port" =~ ^[0-9]+$ ]]
  if [[ $kind == php ]]; then
    key="$fixture_dir/client-key"; wrong_key="$fixture_dir/client-key-b"; entry=index.php
  else
    key="$fixture_dir/client-key-b"; wrong_key="$fixture_dir/client-key"; entry=index.html
  fi
  hostkey="$fixture_dir/source-hostkeys/zh-sshkeys-$project_id.pub"
  printf '[127.0.0.1]:%s %s\n' "$sftp_port" "$(cat "$hostkey")" > "$fixture_dir/known_hosts"
  sftp_args=(-q -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes
    -o "UserKnownHostsFile=$fixture_dir/known_hosts" -P "$sftp_port" -b - project@127.0.0.1)
  for attempt in {1..15}; do
    if sftp -i "$key" "${sftp_args[@]}" > "$fixture_dir/sftp-$kind.log" 2>&1 <<SFTP
get /files/$entry $fixture_dir/restored-sftp-$kind
SFTP
    then break; fi
    sleep 1
  done
  [[ -f "$fixture_dir/restored-sftp-$kind" ]]
  cmp "$fixture_dir/restored-sftp-$kind" "data/projects/$project_id/$entry"
  if sftp -i "$wrong_key" "${sftp_args[@]}" > "$fixture_dir/foreign-key-$kind.log" 2>&1 <<'SFTP'
pwd
SFTP
  then
    echo 'SFTP accepted the other account client key.' >&2
    exit 1
  fi
  printf 'PASS restored %s SFTP preserves user/host keys and denies the other account key\n' "$kind"
done
for username in migration_owner migration_member; do
  ZSTI_FIXTURE_USERNAME="$username" python3 - "$fixture_dir/login.json" <<'PYLOGIN'
import json,os,pathlib,sys
pathlib.Path(sys.argv[1]).write_text(json.dumps({
    'identifier':os.environ['ZSTI_FIXTURE_USERNAME'],
    'password':os.environ['ZSTI_FIXTURE_PASSWORD'],
}))
PYLOGIN
  curl --insecure --silent --show-error --fail --max-time 30 \
    --cookie-jar "$fixture_dir/cookies" -H 'Origin: https://localhost:8443' \
    -H 'Content-Type: application/json' --data-binary "@$fixture_dir/login.json" \
    https://localhost:8443/api/auth/login > /dev/null
  curl --insecure --silent --show-error --fail --max-time 30 \
    --cookie "$fixture_dir/cookies" https://localhost:8443/api/me > "$fixture_dir/account.json"
  python3 - "$fixture_dir/account.json" "$fixture_dir/source-records.json" "$username" <<'PYACCOUNT'
import json,pathlib,sys
account=json.loads(pathlib.Path(sys.argv[1]).read_text())
source=json.loads(pathlib.Path(sys.argv[2]).read_text())
expected=next(user for user in source['users'] if user['username']==sys.argv[3])
assert account['id']==expected['id'], 'Restored login did not retain the user UUID'
assert account['username']==expected['username']
PYACCOUNT
done
rm -- "$fixture_dir/login.json" "$fixture_dir/cookies" "$fixture_dir/account.json"
unset ZSTI_FIXTURE_PASSWORD
printf '%s\n' 'PASS both restored local accounts authenticate with preserved UUIDs'
printf 'PASS full synthetic migration roundtrip. Evidence in %s\n' "$fixture_dir"
