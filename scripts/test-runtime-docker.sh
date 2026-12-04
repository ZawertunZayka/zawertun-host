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
