#!/usr/bin/env bash
# Disposable GitHub-hosted Docker adoption lab. Never run on an installation.
set -Eeuo pipefail

if [[ ${GITHUB_ACTIONS:-} != true || ${CI:-} != true ||
      ${RUNNER_ENVIRONMENT:-} != github-hosted ||
      ${ZAWERTUN_DISPOSABLE_DOCKER_TESTS:-} != 1 ]]; then
  echo 'Refusing Docker lab: explicit opt-in on a disposable GitHub-hosted CI runner is required.' >&2
  exit 64
fi

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$root"
for executable in docker python3 timeout cargo; do
  command -v "$executable" >/dev/null || { echo "Missing $executable" >&2; exit 1; }
done
[[ -S /var/run/docker.sock ]] || { echo 'Local Docker socket is required.' >&2; exit 1; }
# Pin every command to the disposable runner's local daemon. Ignore inherited
# remote-context/TLS settings rather than accidentally targeting another host.
unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH
docker() {
  command timeout --kill-after=5s "${ZAWERTUN_LAB_DOCKER_TIMEOUT_SECONDS:-30}s" \
    docker --host unix:///var/run/docker.sock "$@"
}
[[ $(docker info --format '{{.CgroupVersion}}') == 2 ]] || {
  echo 'The lab requires cgroups v2.' >&2; exit 1;
}
docker info --format '{{json .SecurityOptions}}' | python3 -c '
import json,sys
options=json.load(sys.stdin)
if "name=apparmor" not in options or "name=seccomp,profile=builtin" not in options:
    sys.exit("Docker must retain AppArmor and its builtin default seccomp profile")
'

project=$(python3 -c 'import uuid; print(uuid.uuid4())')
owner=$(python3 -c 'import uuid; print(uuid.uuid4())')
lab_root=$(mktemp -d /tmp/zh-php-adoption-XXXXXXXX)
chmod 700 "$lab_root"
printf '%s\n' "$project" > "$lab_root/.zawertun-disposable-lab"
container_id=''
network_id=''
image_id=''
postgres_id=''
image_tag="zawertun-disposable/php-adoption:$project"
marker=php-adoption-v1

diagnostics() {
  echo 'Disposable PHP lab diagnostics (no environment variables or raw inspect):' >&2
  if [[ -n $container_id ]]; then
    docker inspect "$container_id" --format '{{json .}}' | python3 -c '
import json,sys
raw=json.load(sys.stdin)
host=raw.get("HostConfig") or {}
fields=("ReadonlyRootfs","Privileged","CapAdd","CapDrop","SecurityOpt","Binds","Mounts","Tmpfs",
        "PidMode","IpcMode","UtsMode","UsernsMode","CgroupnsMode","MaskedPaths","ReadonlyPaths",
        "Runtime","OomKillDisable","OomScoreAdj","CpuRealtimePeriod","CpuRealtimeRuntime","RestartPolicy","LogConfig","Memory","MemorySwap","NanoCpus","PidsLimit")
config=raw.get("Config") or {}
state=raw.get("State") or {}
networks=(raw.get("NetworkSettings") or {}).get("Networks") or {}
print(json.dumps({"Id":raw.get("Id"),"Name":raw.get("Name"),"Image":raw.get("Image"),
 "Config":{key:config.get(key) for key in ("User","WorkingDir")},
 "State":{key:state.get(key) for key in ("Status","Running","ExitCode","OOMKilled","Paused","Restarting","Dead")},
 "HostConfig":{key:host.get(key) for key in fields},"Mounts":raw.get("Mounts"),
 "Networks":{name:{key:value.get(key) for key in ("NetworkID","EndpointID")} for name,value in networks.items()},
 "AppArmorProfile":raw.get("AppArmorProfile"),"ProcessLabel":raw.get("ProcessLabel"),"MountLabel":raw.get("MountLabel")},sort_keys=True))
' >&2 || true
  fi
  if [[ -n $network_id ]]; then
    docker network inspect "$network_id" --format '{{json .}}' | python3 -c '
import json,sys
raw=json.load(sys.stdin)
keys=("Id","Name","Driver","Scope","Internal","Attachable","Ingress","ConfigOnly","Options","Containers")
print(json.dumps({key:raw.get(key) for key in keys},sort_keys=True))
' >&2 || true
  fi
}

cleanup() {
  local result=$? failed=0 actual
  trap - EXIT INT TERM
  set +e
  if (( result != 0 )); then diagnostics; fi
  # Never delete by a broad name/label filter, prune shared state or force image
  # deletion. A matching ownership label is required before each exact cleanup.
  if [[ -n $container_id ]]; then
    actual=$(docker inspect "$container_id" --format '{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.project"}}')
    if [[ $actual == "$marker:$project" ]]; then
      docker rm -f "$container_id" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of container without lab ownership labels.' >&2; failed=1
    fi
  fi
  if [[ -n $postgres_id ]]; then
    actual=$(docker inspect "$postgres_id" --format '{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.disposable-project"}}')
    if [[ $actual == "$marker:$project" ]]; then
      docker rm -f "$postgres_id" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of PostgreSQL without lab ownership labels.' >&2; failed=1
    fi
  fi
  if [[ -n $network_id ]]; then
    actual=$(docker network inspect "$network_id" --format '{{index .Labels "zawertun.disposable-test"}}:{{index .Labels "zawertun.project"}}')
    if [[ $actual == "$marker:$project" ]]; then
      docker network rm "$network_id" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of network without lab ownership labels.' >&2; failed=1
    fi
  fi
  if [[ -n $image_id ]]; then
    actual=$(docker image inspect "$image_tag" --format '{{.Id}}:{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.project"}}')
    if [[ $actual == "$image_id:$marker:$project" ]]; then
      docker image rm "$image_tag" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of image tag without matching immutable ID and ownership labels.' >&2; failed=1
    fi
  fi
  python3 - "$lab_root" "$project" <<'PY' || failed=1
import os,pathlib,shutil,sys
root=pathlib.Path(sys.argv[1])
marker=root/".zawertun-disposable-lab"
if (root.is_symlink() or not root.name.startswith("zh-php-adoption-") or root.stat().st_uid!=os.getuid()
    or marker.is_symlink() or not marker.is_file() or marker.read_text().strip()!=sys.argv[2]):
    sys.exit("Refusing removal of an unowned Docker lab directory")
shutil.rmtree(root)
PY
  if (( result == 0 && failed != 0 )); then result=1; fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

projects_root="$lab_root/projects"
mkdir -p "$projects_root/$project"
chmod 777 "$projects_root/$project"
printf '%s\n' '<?php header("Content-Type: text/plain"); echo "ZSTI Docker lab OK";' \
  > "$projects_root/$project/index.php"
chmod 644 "$projects_root/$project/index.php"

ZAWERTUN_LAB_DOCKER_TIMEOUT_SECONDS=480 docker build \
  --label "zawertun.disposable-test=$marker" --label "zawertun.project=$project" \
  -t "$image_tag" -f docker/php/Dockerfile docker/php
image_id=$(docker image inspect "$image_tag" --format '{{.Id}}')
bridge_suffix=${project//-/}
network_id=$(docker network create --driver bridge --internal \
  --label "zawertun.disposable-test=$marker" --label "zawertun.project=$project" \
  --opt "com.docker.network.bridge.name=zh${bridge_suffix:0:10}" "zh-net-$project")
container_id=$(docker create --name "zh-p-$project" --hostname ci-php-lab \
  --user 1000:1000 --workdir /var/www/html --network "zh-net-$project" \
  --label "zawertun.project=$project" --label "zawertun.owner=$owner" \
  --label "zawertun.disposable-test=$marker" \
  --env HOME=/var/www/html --env 'PS1=project@ci-php-lab:/var/www/html$ ' \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --ipc private --cgroupns private --restart no \
  --memory 128m --memory-swap 128m --cpus 0.25 --pids-limit 64 \
  --volume "$projects_root/$project:/var/www/html:rw" \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000 \
  --log-driver json-file --log-opt max-size=5m --log-opt max-file=2 \
  "$image_tag")
docker start "$container_id" >/dev/null

probe_php() {
  for attempt in $(seq 1 30); do
    if docker exec "$container_id" php -r '
      $context=stream_context_create(["http"=>["timeout"=>2]]);
      exit(@file_get_contents("http://127.0.0.1:8080/",false,$context)==="ZSTI Docker lab OK"?0:1);
    '; then
      return 0
    fi
    sleep 1
  done
  echo 'PHP HTTP fixture did not become ready.' >&2
  return 1
}

assert_kernel_limits() {
  local status memory swap cpu pids
  [[ $(docker inspect "$container_id" --format '{{.AppArmorProfile}}') == docker-default ]] || {
    echo 'PHP container lost the Docker AppArmor profile.' >&2; return 1;
  }
  status=$(docker exec "$container_id" awk '/^(Uid|Gid|NoNewPrivs|Seccomp):/' /proc/1/status)
  memory=$(docker exec "$container_id" cat /sys/fs/cgroup/memory.max)
  swap=$(docker exec "$container_id" cat /sys/fs/cgroup/memory.swap.max)
  cpu=$(docker exec "$container_id" cat /sys/fs/cgroup/cpu.max)
  pids=$(docker exec "$container_id" cat /sys/fs/cgroup/pids.max)
  python3 - "$status" "$memory" "$swap" "$cpu" "$pids" <<'PY'
import sys
fields={line.split(":",1)[0]:line.split(":",1)[1].split() for line in sys.argv[1].splitlines()}
if fields.get("Uid")!=["1000"]*4 or fields.get("Gid")!=["1000"]*4:
    sys.exit("PHP runtime must retain unprivileged UID/GID 1000")
if fields.get("NoNewPrivs")!=["1"] or fields.get("Seccomp")!=["2"]:
    sys.exit("PHP runtime must retain no-new-privileges and seccomp filtering")
if sys.argv[2]!="134217728" or sys.argv[3]!="0" or sys.argv[5]!="64":
    sys.exit("Effective cgroups v2 memory/swap/PID limits do not match Docker configuration")
quota,period=map(int,sys.argv[4].split())
if quota<=0 or period<=0 or quota*4!=period:
    sys.exit("Effective cgroups v2 CPU limit is not 0.25 CPU")
print("Verified actual PHP HTTP, unprivileged process, AppArmor, seccomp and cgroups v2 limits")
PY
}

probe_php
assert_kernel_limits
export ZAWERTUN_TEST_PROJECT="$project" ZAWERTUN_TEST_OWNER="$owner"
export ZAWERTUN_TEST_CONTAINER_ID="$container_id" ZAWERTUN_TEST_NETWORK_ID="$network_id"
export ZAWERTUN_TEST_IMAGE_ID="$image_id" ZAWERTUN_TEST_PROJECTS_ROOT="$projects_root"
export ZAWERTUN_TEST_DOCKER_SOCKET=/var/run/docker.sock
timeout --kill-after=10s 600s cargo +1.99.1 test --locked --manifest-path rust/Cargo.toml \
  -p zawertun-runtime-inspector --test docker_lab -- --ignored --nocapture
probe_php
assert_kernel_limits


# Exercise the compiled executable against real SQLx/PostgreSQL and Bollard,
# not a second fake RecoverySource. This DB has no network and no exposed port.
pg_image=postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
pg_socket="$lab_root/pgsocket"
mkdir "$pg_socket"
# Only this bound child is writable by the image's postgres UID. The enclosing
# lab stays 0700 and the DB socket is unavailable outside the disposable lab.
chmod 777 "$pg_socket"
pg_password=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
ZAWERTUN_LAB_DOCKER_TIMEOUT_SECONDS=300 docker pull "$pg_image" >/dev/null
# Official entrypoint initializes via its compiled default Unix socket with
# PGHOST cleared. Retain that socket in addition to the private host-mounted one.
postgres_id=$(docker run --detach --name "zh-lab-pg-$project" \
  --label "zawertun.disposable-test=$marker" --label "zawertun.disposable-project=$project" \
  --restart=no --network none --memory 256m --memory-swap 256m --cpus .5 --pids-limit 80 \
  --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,size=128m \
  --volume "$pg_socket:/run/zh-postgres:rw" \
  --env POSTGRES_USER=zawertun --env POSTGRES_DB=zawertun_runtime_exercise_test \
  --env POSTGRES_PASSWORD="$pg_password" \
  "$pg_image" postgres -c listen_addresses= -c unix_socket_directories=/var/run/postgresql,/run/zh-postgres \
  -c shared_buffers=32MB -c max_connections=12)
pg_ready=false
for _ in {1..60}; do
  # pg_isready alone can succeed against the temporary initialization server.
  # PID1 becomes postgres only after the official entrypoint finishes setup.
  if docker exec "$postgres_id" sh -c 'test "$(cat /proc/1/comm)" = postgres && exec pg_isready -h /run/zh-postgres -U zawertun -d zawertun_runtime_exercise_test' >/dev/null 2>&1; then
    pg_ready=true; break
  fi
  sleep 1
done
if ! "$pg_ready"; then
  echo 'Disposable PostgreSQL did not become ready.' >&2
  # No raw logs, environment or connection strings. Print only state fields and
  # fixed diagnostic categories after checking exact fixture ownership.
  actual=$(docker inspect "$postgres_id" --format '{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.disposable-project"}}')
  if [[ $actual == "$marker:$project" ]]; then
    docker inspect "$postgres_id" --format '{{json .State}}' | python3 -c '
import json,sys
state=json.load(sys.stdin)
print(json.dumps({key:state.get(key) for key in ("Running","ExitCode","OOMKilled","Dead","Restarting")},sort_keys=True))
' >&2 || true
    docker logs --tail 200 "$postgres_id" 2>&1 | python3 -c '
import json,sys
text=sys.stdin.read().lower()
categories={
 "permission":("permission denied","operation not permitted"),
 "storage_full":("no space left on device","disk full"),
 "socket_missing":("no such file or directory","could not connect to server"),
 "configuration":("invalid value for parameter","unrecognized configuration parameter","syntax error"),
 "authentication":("password authentication failed","no pg_hba.conf entry"),
 "initialization_complete":("postgresql init process complete",),
 "accepting_connections":("database system is ready to accept connections",),
}
print(json.dumps({name:any(phrase in text for phrase in phrases) for name,phrases in categories.items()},sort_keys=True))
' >&2 || true
  fi
  exit 1
fi
python3 - "$project" "$owner" "$container_id" "$root/apps/backend/src/sftpConfiguration.ts" > "$lab_root/runtime.sql" <<'PYSQL'
import pathlib,re,sys,uuid
project,owner,container=sys.argv[1:4]
assert str(uuid.UUID(project))==project and str(uuid.UUID(owner))==owner
assert re.fullmatch(r"[0-9a-f]{64}",container)
print("CREATE TABLE users(id uuid PRIMARY KEY,disabled boolean NOT NULL DEFAULT false,banned boolean NOT NULL DEFAULT false,banned_until timestamptz);")
print("CREATE TABLE projects(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),runtime text NOT NULL,execution_mode text NOT NULL,status text NOT NULL,slug text NOT NULL,container_id text NOT NULL,memory_mb integer NOT NULL,storage_mb integer NOT NULL,sftp_port integer);")
print("CREATE TABLE audit_logs(id uuid PRIMARY KEY,user_id uuid REFERENCES users(id),action text NOT NULL);")
print(f"INSERT INTO users(id) VALUES('{owner}');")
print(f"INSERT INTO projects(id,user_id,runtime,execution_mode,status,slug,container_id,memory_mb,storage_mb) VALUES('{project}','{owner}','php','docker','running','ci-php-lab','{container}',128,500);")
# Reuse the production migration verbatim. Reject future interpolation/escaping
# rather than invent a divergent fixture schema or execute TypeScript imports.
with pathlib.Path(sys.argv[4]).open("rb") as source:
    raw=source.read(65537)
if len(raw)>65536:
    sys.exit("Private SFTP schema source exceeds the lab extraction bound")
text=raw.decode("utf-8")
exports=re.findall(r"(?m)^export const sftpConfigurationMigration\b",text)
literals=re.findall(r"(?m)^export const sftpConfigurationMigration=`([^`]*)`;",text)
if len(exports)!=1 or len(literals)!=1:
    sys.exit("Expected exactly one literal private SFTP migration export")
migration=literals[0]
if "${" in migration or "\\" in migration or not migration.strip().startswith("CREATE TABLE IF NOT EXISTS project_sftp_configuration("):
    sys.exit("Private SFTP migration is not a plain unescaped SQL literal")
print(migration)
PYSQL
cat rust/crates/runtime-store/migrations/001_create_intents.sql >> "$lab_root/runtime.sql"
printf "INSERT INTO rust_project_intents(project_id,epoch,revision,desired) VALUES('%s','%s',0,'enabled');\n" "$project" "$project" >> "$lab_root/runtime.sql"
docker exec -i "$postgres_id" psql -X -v ON_ERROR_STOP=1 -h /run/zh-postgres -U zawertun -d zawertun_runtime_exercise_test < "$lab_root/runtime.sql" >/dev/null
export ZAWERTUN_EXPERIMENTAL_RUNTIME=1
export ZAWERTUN_AUDIT_DATABASE_URL
ZAWERTUN_AUDIT_DATABASE_URL=$(python3 - "$pg_socket" "$pg_password" <<'PYURI'
import sys,urllib.parse
print("postgres://zawertun:"+urllib.parse.quote(sys.argv[2],safe="")+"@localhost/zawertun_runtime_exercise_test?"+urllib.parse.urlencode({"host":sys.argv[1]}))
PYURI
)
unset pg_password
export ZAWERTUN_AUDIT_PHP_IMAGE_ID="$image_id"
export ZAWERTUN_AUDIT_APPARMOR_PROFILE=docker-default
export ZAWERTUN_AUDIT_PROJECTS_ROOT="$projects_root"
export ZAWERTUN_AUDIT_PHP_NETWORKS="$project=$network_id,-,-"
timeout --kill-after=10s 600s cargo +1.99.1 build --locked --manifest-path rust/Cargo.toml \
  -p zawertun-runtime-inspector --bin zawertun-runtime-inspector
runtime_binary="$root/rust/target/debug/zawertun-runtime-inspector"
# Existing in-process profile test above remains intact. Its HTTP request/exec
# probes have completed; this one isolated PHP workload is now explicitly idle.
docker stop --time 5 "$container_id" >/dev/null
[[ $(docker inspect "$container_id" --format '{{.State.Running}}') == false ]] || exit 1
exercise_result=$(timeout --kill-after=10s 180s "$runtime_binary" --exercise-php-runtime /var/run/docker.sock)
[[ $exercise_result == 'php_runtime_exercised=1 writer_ready=false host_attestation=false' ]] || {
  echo 'Rust executable did not complete its bounded runtime exercise.' >&2; exit 1;
}
[[ $(docker inspect "$container_id" --format '{{.State.Running}}') == false ]] || {
  echo 'Runtime exercise did not leave its PHP fixture stopped.' >&2; exit 1;
}
printf '%s\n' "$exercise_result"
echo 'Verified actual Rust executable with PostgreSQL desired state and real Docker runtime operations (disposable component test only).'
# ExposedPorts is a JSON object; the client must not invent drift from its
# randomized map-to-vector order. Keep the same strict checks on every pass.
for attempt in {1..5}; do
  audit_result=$(timeout --kill-after=5s 45s "$runtime_binary" --audit-php /var/run/docker.sock)
  [[ $audit_result == 'php_metadata_verified=1 running=0 writer_ready=false host_attestation=false' ]] || {
    echo 'Repeated stopped PHP metadata verification failed.' >&2; exit 1;
  }
done
echo 'Verified five unchanged stopped PHP snapshots without disabling drift detection.'
