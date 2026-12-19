#!/usr/bin/env bash
# Real Node broker + PostgreSQL + SFTP component lab. Never an installation test
# or a claim about 300 sites, physical HDD throughput, or full lease recovery.
set -Eeuo pipefail
if [[ ${GITHUB_ACTIONS:-} != true || ${CI:-} != true || ${RUNNER_ENVIRONMENT:-} != github-hosted || ${ZAWERTUN_DISPOSABLE_DOCKER_TESTS:-} != 1 ]]; then
  echo 'Refusing native SFTP lab: explicit disposable GitHub-hosted CI is required.' >&2; exit 64
fi
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd -- "$repo"
for tool in docker python3 timeout node npm sudo ssh-keygen sftp cargo; do command -v "$tool" >/dev/null || { echo "Missing fixture tool: $tool" >&2; exit 1; }; done
[[ -S /var/run/docker.sock ]] || { echo 'Local Docker socket is required.' >&2; exit 1; }
sudo -n true
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_TLS_VERIFY DOCKER_CERT_PATH BUILDX_BUILDER BUILDKIT_HOST
export DOCKER_CONFIG=${DOCKER_CONFIG:-$HOME/.docker}
docker(){ command timeout --kill-after=5s 45s docker --host unix:///var/run/docker.sock "$@"; }
token=$(python3 -c 'import uuid; print(uuid.uuid4())')
project=$(python3 -c 'import uuid; print(uuid.uuid4())')
owner=$(python3 -c 'import uuid; print(uuid.uuid4())')
label=zawertun.disposable-native-sftp
image=zawertun/sftp:local
broker_image="zawertun-disposable/native-sftp-broker:$token"
pg_image=postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
lab=$(mktemp -d /tmp/zh-native-sftp-XXXXXXXX)
chmod 700 "$lab"
printf '%s\n' "$token" > "$lab/.native-sftp-token"
project_directory="/opt/zawertun-host/data/projects/$project"
project_marker="/opt/zawertun-host/data/.native-sftp-$project"
php_image="zawertun-disposable/handoff:$token"
php='' php_network='' broker='' postgres='' writer='' sockets='' keys='' network='' image_id=''
cleanup(){
  local result=$? failed=0 item actual observed native_absent=false
  trap - EXIT INT TERM
  set +e
  # The workflow deliberately creates only the canonical project ownership
  # label. Its UUID + exact name + immutable fixture image + outside root marker
  # identify it, without broad project filters or adding an unsupported label.
  if docker inspect "zh-sftp-$project" >/dev/null 2>&1; then
    actual=$(docker inspect "zh-sftp-$project" --format '{{.Id}}')
    if [[ -n $image_id && $(docker inspect "$actual" --format '{{.Name}}:{{.Image}}:{{index .Config.Labels "zawertun.project"}}') == "/zh-sftp-$project:$image_id:$project" ]]; then
      if docker rm -f "$actual" >/dev/null; then native_absent=true; else failed=1; fi
    else
      echo 'Refusing cleanup of unowned native SFTP container' >&2;failed=1;native_absent=false
    fi
  else
    # An inspect transport failure is NOT evidence that a container is absent.
    if observed=$(docker ps -a --filter "name=^/zh-sftp-$project$" --format '{{.ID}}') && [[ -z $observed ]]; then native_absent=true; fi
  fi
  for item in "$php" "$broker" "$postgres"; do
    [[ -z $item ]] && continue
    if [[ $(docker inspect "$item" --format "{{index .Config.Labels \"$label\"}}") == "$token" ]]; then docker rm -f "$item" >/dev/null || failed=1
    else echo 'Refusing cleanup of unowned fixture container' >&2;failed=1;fi
  done
  for item in "$keys" "$writer" "$sockets"; do
    [[ -z $item ]] && continue
    if [[ $(docker volume inspect "$item" --format "{{index .Labels \"$label\"}}") == "$token" ]]; then docker volume rm "$item" >/dev/null || failed=1
    else echo 'Refusing cleanup of unowned fixture volume' >&2;failed=1;fi
  done
  if [[ -n $php_network ]]; then
    if [[ $(docker network inspect "$php_network" --format "{{index .Labels \"$label\"}}") == "$token" ]]; then docker network rm "$php_network" >/dev/null || failed=1
    else echo 'Refusing cleanup of unowned PHP network' >&2;failed=1;fi
  fi
  if [[ -n $network ]]; then
    if [[ $(docker network inspect "$network" --format "{{index .Labels \"$label\"}}") == "$token" ]]; then docker network rm "$network" >/dev/null || failed=1
    else echo 'Refusing cleanup of unowned SFTP network' >&2;failed=1;fi
  fi
  for item in "$image" "$broker_image" "$php_image"; do
    if docker image inspect "$item" >/dev/null 2>&1; then
      if [[ $(docker image inspect "$item" --format "{{index .Config.Labels \"$label\"}}") == "$token" ]]; then docker image rm "$item" >/dev/null || failed=1
      else echo 'Refusing cleanup of unowned fixture image' >&2;failed=1;fi
    fi
  done
  # A failed/timeout fixture may have accepted daemon work still in flight.
  # Retain even owned files on failure rather than assuming process exit drained it.
  if (( result == 0 && failed == 0 )) && "$native_absent"; then
    sudo -n python3 - "$project" "$token" <<'PY' || failed=1
import os,pathlib,re,shutil,stat,sys
project,token=sys.argv[1:]
assert re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',project)
root=pathlib.Path('/opt/zawertun-host/data/projects')/project
marker=root.parent.parent/('.native-sftp-'+project)
if not os.path.lexists(root) and not os.path.lexists(marker): sys.exit(0)
info=marker.lstat()
assert stat.S_ISREG(info.st_mode) and info.st_uid==0 and info.st_nlink==1 and stat.S_IMODE(info.st_mode)==0o600
assert marker.read_text().strip()==token+':'+project
for ancestor in root.parents:
    info=ancestor.lstat();assert stat.S_ISDIR(info.st_mode) and info.st_uid==0 and not info.st_mode&0o022
if os.path.lexists(root):
    info=root.lstat();assert stat.S_ISDIR(info.st_mode) and info.st_uid in (0,1000)
    shutil.rmtree(root)
marker.unlink()
PY
  else echo 'Fixture failed or native absence is unconfirmed; project fixture directory retained for safety' >&2;fi
  python3 - "$lab" "$token" <<'PY' || failed=1
import os,pathlib,shutil,stat,sys
root=pathlib.Path(sys.argv[1]);info=root.lstat()
assert root.parent==pathlib.Path('/tmp') and root.name.startswith('zh-native-sftp-')
assert stat.S_ISDIR(info.st_mode) and info.st_uid==os.getuid() and stat.S_IMODE(info.st_mode)==0o700
marker=root/'.native-sftp-token';assert marker.is_file() and not marker.is_symlink() and marker.read_text().strip()==sys.argv[2]
shutil.rmtree(root)
PY
  if (( result==0 && failed!=0 ));then result=1;fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# Fixed approved names must be absent; never replace any existing installation.
if docker image inspect "$image" >/dev/null 2>&1 || docker network inspect zawertun-sftp >/dev/null 2>&1 || docker volume inspect "zh-sshkeys-$project" >/dev/null 2>&1 || docker inspect "zh-sftp-$project" >/dev/null 2>&1; then
  echo 'Native SFTP fixture names already exist; a fresh runner is required.' >&2;exit 1
fi
sudo -n python3 - "$project" "$token" <<'PY'
import os,pathlib,re,stat,sys
project,token=sys.argv[1:]
assert re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}',project)
# GitHub-hosted /opt may be runner-owned/writable. In this explicitly
# disposable VM only, harden that real directory before placing a fixed-path
# privileged fixture beneath it. Never relax ancestry checks to accept it.
opt=pathlib.Path('/opt');info=opt.lstat();assert stat.S_ISDIR(info.st_mode) and not opt.is_symlink()
os.chown(opt,0,0);os.chmod(opt,0o755)
base=pathlib.Path('/opt/zawertun-host/data/projects')
for directory in reversed((base,*base.parents)):
    if not os.path.lexists(directory): directory.mkdir(mode=0o755)
    info=directory.lstat();assert stat.S_ISDIR(info.st_mode) and info.st_uid==0 and not info.st_mode&0o022, 'Unsafe fixture ancestor: '+str(directory)
root=base/project;marker=base.parent/('.native-sftp-'+project)
assert not os.path.lexists(root) and not os.path.lexists(marker)
fd=os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
with os.fdopen(fd,'w') as stream: stream.write(token+':'+project+'\n');stream.flush();os.fsync(stream.fileno())
root.mkdir(mode=0o755);os.chown(root,1000,1000)
PY
ssh-keygen -q -t ed25519 -N '' -f "$lab/key1"
ssh-keygen -q -t ed25519 -N '' -f "$lab/key2"
chmod 600 "$lab/key1" "$lab/key2"
command timeout --kill-after=10s 600s cargo +1.99.1 build --locked --manifest-path "$repo/rust/Cargo.toml" -p zawertun-runtime-inspector --bin zawertun-runtime-inspector
command timeout --kill-after=10s 600s docker --host unix:///var/run/docker.sock build --label "$label=$token" --tag "$image" "$repo/docker/sftp"
image_id=$(docker image inspect "$image" --format '{{.Id}}')
command timeout --kill-after=10s 600s docker --host unix:///var/run/docker.sock build --label "$label=$token" --tag "$broker_image" "$repo/apps/runtime"
network=$(docker network create --driver bridge --label "$label=$token" --opt com.docker.network.bridge.enable_icc=false --opt com.docker.network.bridge.name=zh-sftp zawertun-sftp)
writer=$(docker volume create --label "$label=$token" "zh-native-writer-$token")
sockets=$(docker volume create --label "$label=$token" "zh-native-socket-$token")
keys=$(docker volume create --label "$label=$token" "zh-sshkeys-$project")
command timeout --kill-after=10s 300s docker --host unix:///var/run/docker.sock pull "$pg_image"
postgres=$(docker run --detach --name zh-postgres --label "$label=$token" --restart=no --memory 256m --memory-swap 256m --cpus .5 --pids-limit 80 \
  --publish 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data:rw,nosuid,nodev,size=128m \
  --env POSTGRES_USER=zawertun --env POSTGRES_DB=zawertun --env POSTGRES_HOST_AUTH_METHOD=trust \
  "$pg_image" postgres -c shared_buffers=32MB -c max_connections=12)
pg_ready=false
for _ in {1..60};do if docker exec "$postgres" pg_isready -U zawertun -d zawertun >/dev/null 2>&1;then pg_ready=true;break;fi;sleep 1;done
"$pg_ready" || { echo 'Disposable PostgreSQL did not become ready' >&2;exit 1; }
pg_port=$(docker inspect "$postgres" --format '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}')
broker=$(docker run --detach --name zh-runtime --label "$label=$token" --restart=no --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  --memory 96m --pids-limit 32 --env ZAWERTUN_NATIVE_SFTP_NETWORK=zawertun-sftp \
  --volume "$writer:/run/zawertun-writer" --volume "$sockets:/run/zawertun-runtime" --volume /var/run/docker.sock:/var/run/docker.sock "$broker_image")
broker_ready=false
for _ in {1..30};do
  if docker exec "$broker" node -e "require('node:http').get({socketPath:'/run/zawertun-runtime/runtime.sock',path:'/_ping'},r=>{r.resume();process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1))" >/dev/null 2>&1;then broker_ready=true;break;fi
  sleep 1
done
"$broker_ready" || { echo 'Disposable runtime broker did not become ready' >&2;exit 1; }
socket_root=$(docker volume inspect "$sockets" --format '{{.Mountpoint}}')
# Use an actual PHP-FPM image with a private network for the final handoff.
command timeout --kill-after=10s 600s docker --host unix:///var/run/docker.sock build \
  --label "$label=$token" --tag "$php_image" "$repo/docker/php"
php_image_id=$(docker image inspect "$php_image" --format '{{.Id}}')
php_network=$(docker network create --driver bridge --internal --label "$label=$token" \
  --label "zawertun.project=$project" "zh-net-$project")
php=$(docker create --name "zh-p-$project" --hostname ci-handoff \
  --user 1000:1000 --workdir /var/www/html --network "zh-net-$project" \
  --label "zawertun.project=$project" --label "zawertun.owner=$owner" --label "$label=$token" \
  --read-only --cap-drop ALL --security-opt no-new-privileges:true --restart no \
  --memory 128m --memory-swap 128m --cpus .25 --pids-limit 64 \
  --volume "$project_directory:/var/www/html:rw" \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000 \
  --log-driver json-file --log-opt max-size=5m --log-opt max-file=2 "$php_image")
npm ci --prefix apps/backend
node_binary=$(command -v node)
sudo -n env GITHUB_ACTIONS=true CI=true RUNNER_ENVIRONMENT=github-hosted ZAWERTUN_DISPOSABLE_DOCKER_TESTS=1 \
  ZH_PHP_ID="$php" ZH_PHP_NETWORK="$php_network" ZH_PHP_IMAGE="$php_image_id" \
  ZH_NATIVE_TOKEN="$token" ZH_NATIVE_PROJECT="$project" ZH_NATIVE_OWNER="$owner" ZH_NATIVE_DIRECTORY="$lab" \
  ZH_NATIVE_BROKER_ID="$broker" ZH_NATIVE_POSTGRES_ID="$postgres" ZH_NATIVE_PG_PORT="$pg_port" \
  ZH_NATIVE_SOCKET_VOLUME="$sockets" ZH_NATIVE_SOCKET="$socket_root/runtime.sock" \
  ZH_NATIVE_IMAGE_ID="$image_id" ZH_NATIVE_NETWORK_ID="$network" ZH_NATIVE_RUST_AUDIT_BIN="$repo/rust/target/debug/zawertun-runtime-inspector" \
  timeout --kill-after=10s 240s "$node_binary" --import "$repo/apps/backend/node_modules/tsx/dist/loader.mjs" "$repo/tests/native-sftp-docker.ts"
