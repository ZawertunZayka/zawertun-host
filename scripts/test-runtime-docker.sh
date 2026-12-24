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
for executable in docker python3 timeout cargo ssh-keygen curl; do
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
edge_pid=''
lab_root=$(mktemp -d /tmp/zh-php-adoption-XXXXXXXX)
chmod 700 "$lab_root"
printf '%s\n' "$project" > "$lab_root/.zawertun-disposable-lab"
container_id=''
network_id=''
image_id=''
postgres_id=''
sftp_container_id=''
sftp_image_id=''
sftp_network_id=''
sftp_volume=''
sftp_image_tag="zawertun-disposable/sftp-adoption:$project"
image_tag="zawertun-disposable/php-adoption:$project"
marker=php-adoption-v1

pressure_summary() {
  local metric
  {
    printf 'Docker lab CPUs=%s load1=%s\n' "$(nproc)" "$(cut -d' ' -f1 /proc/loadavg)"
    grep -E '^(MemAvailable|MemTotal):' /proc/meminfo
    for metric in /proc/pressure/{cpu,io,memory} /sys/fs/cgroup/{cpu.max,memory.current,memory.max,memory.events}; do
      if [[ -r "$metric" ]]; then
        printf '%s: ' "$metric"
        cat "$metric"
      fi
    done
  } >&2
}

diagnostics() {
  pressure_summary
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
  if [[ -n $sftp_container_id ]]; then
    docker inspect "$sftp_container_id" --format '{{json .}}' | python3 -c '
import json,sys
raw=json.load(sys.stdin)
expected_id,expected_image,project,marker=sys.argv[1:]
config=raw.get("Config") or {};host=raw.get("HostConfig") or {};labels=config.get("Labels") or {}
if (raw.get("Id")!=expected_id or raw.get("Image")!=expected_image or raw.get("Name")!="/zh-sftp-"+project
    or labels.get("zawertun.project")!=project or labels.get("zawertun.disposable-test")!=marker):
    sys.exit("Refusing SFTP diagnostics without exact fixture ownership")
caps={"CHOWN","DAC_OVERRIDE","SETUID","SETGID","SYS_CHROOT"}
actual_caps=host.get("CapAdd") or []
masked={"/proc/acpi","/proc/asound","/proc/interrupts","/proc/kcore","/proc/keys","/proc/latency_stats","/proc/sched_debug","/proc/scsi","/proc/timer_list","/proc/timer_stats","/sys/devices/virtual/powercap","/sys/firmware"}
readonly={"/proc/bus","/proc/fs","/proc/irq","/proc/sys","/proc/sysrq-trigger"}
checks={
 "root_user":config.get("User") in ("","root","0"),
 "readonly_root":host.get("ReadonlyRootfs") is True,"not_privileged":host.get("Privileged") is False,
 "cap_drop_all":host.get("CapDrop")==["ALL"],
 "native_caps_exact":len(actual_caps)==5 and set(actual_caps)==caps,
 "native_caps_prefixed":len(actual_caps)==5 and set(actual_caps)=={"CAP_"+cap for cap in caps},
 "no_new_privileges":host.get("SecurityOpt")==["no-new-privileges:true"],
 "apparmor_default":raw.get("AppArmorProfile")=="docker-default",
 "private_cgroups":host.get("CgroupnsMode")=="private","private_ipc":host.get("IpcMode")=="private",
 "no_host_namespaces":all(host.get(key) in (None,"") for key in ("PidMode","UtsMode","UTSMode","UsernsMode")),
 "runtime_runc":host.get("Runtime")=="runc",
 "no_devices":all(not host.get(key) for key in ("Devices","DeviceRequests","DeviceCgroupRules")),
 "no_extra_groups":not host.get("GroupAdd"),"no_sysctls":not host.get("Sysctls"),
 "oom_killer_enabled":host.get("OomKillDisable") is not True,
 "no_oom_protection":(host.get("OomScoreAdj") or 0)>=0,
 "no_realtime_cpu":all(not host.get(key) for key in ("CpuRealtimePeriod","CpuRealtimeRuntime")),
 "masked_baseline":masked.issubset(host.get("MaskedPaths") or []),
 "readonly_baseline":readonly.issubset(host.get("ReadonlyPaths") or []),
}
print("SFTP isolation predicates: "+json.dumps(checks,sort_keys=True))
' "$sftp_container_id" "$sftp_image_id" "$project" "$marker" >&2 || true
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

terminal_pid=
cleanup() {
  local result=$? failed=0 actual
  trap - EXIT INT TERM
  set +e
  if [[ -n $edge_pid ]]; then
    kill "$edge_pid" 2>/dev/null
    wait "$edge_pid" 2>/dev/null
  fi
  if [[ -n $terminal_pid ]]; then
    kill "$terminal_pid" 2>/dev/null
    wait "$terminal_pid" 2>/dev/null
  fi
  if (( result != 0 )); then diagnostics; fi
  # Never delete by a broad name/label filter, prune shared state or force image
  # deletion. A matching ownership label is required before each exact cleanup.
  if [[ -n $sftp_container_id ]]; then
    actual=$(docker inspect "$sftp_container_id" --format '{{.Id}}:{{.Name}}:{{.Image}}:{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.project"}}')
    if [[ $actual == "$sftp_container_id:/zh-sftp-$project:$sftp_image_id:$marker:$project" ]]; then
      docker rm -f "$sftp_container_id" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of SFTP without immutable fixture identity.' >&2; failed=1
    fi
  fi
  if [[ -n $sftp_volume ]]; then
    actual=$(docker volume inspect "$sftp_volume" --format '{{.Name}}:{{index .Labels "zawertun.disposable-test"}}:{{index .Labels "zawertun.project"}}')
    if [[ $actual == "zh-sshkeys-$project:$marker:$project" ]]; then
      docker volume rm "$sftp_volume" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of unowned SFTP key volume.' >&2; failed=1
    fi
  fi
  if [[ -n $sftp_network_id ]]; then
    actual=$(docker network inspect "$sftp_network_id" --format '{{.Id}}:{{.Name}}:{{index .Labels "zawertun.disposable-test"}}:{{index .Labels "zawertun.disposable-project"}}')
    if [[ $actual == "$sftp_network_id:zawertun-sftp:$marker:$project" ]]; then
      docker network rm "$sftp_network_id" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of unowned native SFTP network.' >&2; failed=1
    fi
  fi
  if [[ -n $sftp_image_id ]]; then
    actual=$(docker image inspect "$sftp_image_tag" --format '{{.Id}}:{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.project"}}')
    if [[ $actual == "$sftp_image_id:$marker:$project" ]]; then
      docker image rm "$sftp_image_tag" >/dev/null || failed=1
    else
      echo 'Refusing cleanup of changed SFTP image tag.' >&2; failed=1
    fi
  fi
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
cat > "$projects_root/$project/index.php" <<'PHP'
<?php
header("Content-Type: text/plain");
if (isset($_GET['session'])) {
    if (array_diff(array_keys($_COOKIE), ['PHPSESSID']) || isset($_SERVER['HTTP_AUTHORIZATION'])) {
        http_response_code(403);
        exit;
    }
    session_start(['use_strict_mode' => 1]);
    if (isset($_GET['drain'])) {
        if (($_SESSION['visits'] ?? 0) !== 1 || !touch('/tmp/zh-http-active')) {
            http_response_code(400);
            exit;
        }
        session_write_close();
        for ($i = 0; $i < 240; $i++) {
            clearstatcache();
            if (is_file('/tmp/zh-http-release')) {
                echo 'completed during drain';
                exit;
            }
            usleep(100000);
        }
        http_response_code(504);
        exit;
    }
    if (isset($_GET['upload'])) {
        $file = $_FILES['lesson'] ?? [];
        if (($_SESSION['visits'] ?? 0) !== 4 || ($file['error'] ?? null) !== UPLOAD_ERR_OK ||
            !is_uploaded_file($file['tmp_name']) || file_get_contents($file['tmp_name']) !== 'ZSTI test file') {
            http_response_code(400);
            exit;
        }
        echo 'file verified';
        exit;
    }
    $_SESSION['visits'] = ($_SESSION['visits'] ?? 0) + 1;
    if ($_SESSION['visits'] === 3 && ($_SERVER['REQUEST_METHOD'] !== 'POST' ||
        $_POST !== ['lesson' => 'Gliwice ZSTI'])) {
        http_response_code(400);
        exit;
    }
    if ($_SESSION['visits'] === 3) {
        header('Location: ?session=1&saved=1', true, 302);
    }
    if ($_SESSION['visits'] === 4 && ($_SERVER['REQUEST_METHOD'] !== 'GET' ||
        !isset($_GET['saved']) || $_POST !== [])) {
        http_response_code(400);
        exit;
    }
    if ($_SESSION['visits'] === 5) {
        if ($_SERVER['REQUEST_METHOD'] !== 'POST' || $_POST !== ['logout' => '1']) {
            http_response_code(400);
            exit;
        }
        session_destroy();
        setcookie(session_name(), '', time() - 3600, '/');
        echo 'signed out';
        exit;
    }
    echo 'visits=' . $_SESSION['visits'];
    session_write_close();
    exit;
}
echo "ZSTI Docker lab OK";
PHP
chmod 644 "$projects_root/$project/index.php"

# Keep compilation out of the measured restart window. Bound compiler
# parallelism before building the image so PSI can settle during setup.
lab_test=(cargo +1.99.1 test --locked --manifest-path rust/Cargo.toml
  -p zawertun-runtime-inspector --test docker_lab)
timeout --kill-after=10s 600s "${lab_test[@]}" --jobs 1 --no-run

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

# docker stop can return before the list view and bridge teardown converge.
# Establish the fixture precondition before running the strict audit ONCE.
# Never retry discovery, change the fence, or log raw network metadata.
await_stopped_fixture() {
  local target=$1 bridge=$2 listed state network previous='' deadline=$((SECONDS+10))
  while (( SECONDS < deadline )); do
    state=$(docker inspect --type container --format '{{.Id}}:{{.State.Status}}:{{.State.Pid}}:{{.State.OOMKilled}}' "$target") || return 1
    [[ $state == "$target:exited:0:false" ]] || {
      echo 'Stopped fixture identity, PID, exit or OOM state is unexpected.' >&2
      return 1
    }
    listed=$(docker ps --all --no-trunc --filter "id=$target" --format '{{.ID}}:{{.State}}') || return 1
    network=$(docker network inspect --format '{{.Id}}:{{len .Containers}}:{{json .}}' "$bridge") || return 1
    if [[ $listed == "$target:exited" && $network == "$bridge:0:"* ]]; then
      if [[ $network == "$previous" ]]; then return 0; fi
      previous=$network
    else
      previous=''
    fi
    sleep 0.2
  done
  echo 'Docker list and isolated bridge did not settle after stop.' >&2
  return 1
}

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
(
  cd apps/backend
  timeout --kill-after=5s 30s node --import tsx test/terminalDocker.integration.ts
)
pressure_summary
timeout --kill-after=10s 600s "${lab_test[@]}" --jobs 1 -- --ignored --nocapture
probe_php
assert_kernel_limits


# Add one real native-SFTP companion AFTER the existing PHP-only adoption test.
# Never replace a global network or bridge already present on the runner.
if docker network inspect zawertun-sftp >/dev/null 2>&1; then
  echo 'Refusing to replace an existing native SFTP network.' >&2; exit 1
fi
python3 - <<'PYBRIDGE'
import socket,sys
if any(name=="zh-sftp" for _,name in socket.if_nameindex()):
    sys.exit("Refusing to reuse an existing native SFTP bridge")
PYBRIDGE
if docker volume inspect "zh-sshkeys-$project" >/dev/null 2>&1; then
  echo 'Refusing to reuse an existing SFTP key volume.' >&2; exit 1
fi
secrets_root="$lab_root/secrets"
mkdir -m 700 "$secrets_root"
ssh-keygen -q -t ed25519 -N '' -C disposable-runtime-fixture -f "$secrets_root/id_ed25519"
chmod 600 "$secrets_root/id_ed25519"
ZAWERTUN_LAB_DOCKER_TIMEOUT_SECONDS=300 docker build \
  --label "zawertun.disposable-test=$marker" --label "zawertun.project=$project" \
  -t "$sftp_image_tag" -f docker/sftp/Dockerfile docker/sftp >/dev/null
sftp_image_id=$(docker image inspect "$sftp_image_tag" --format '{{.Id}}')
sftp_network_id=$(docker network create --driver bridge \
  --label "zawertun.disposable-test=$marker" --label "zawertun.disposable-project=$project" \
  --opt com.docker.network.bridge.name=zh-sftp \
  --opt com.docker.network.bridge.enable_icc=false zawertun-sftp)
sftp_volume=$(docker volume create --driver local \
  --label "zawertun.disposable-test=$marker" --label "zawertun.project=$project" \
  "zh-sshkeys-$project")
# Reserve an explicit loopback port; Docker must not be asked for an empty
# HostPort. A collision after close causes create/start to fail, never fallback.
sftp_port=$(python3 - <<'PYPORT'
import socket
with socket.socket() as listener:
    listener.bind(("127.0.0.1",0))
    print(listener.getsockname()[1])
PYPORT
)
# Use the exact Engine API recipe emitted by nativeSftp.ts. Docker CLI may
# normalize capability spelling differently; do not relax Rust adoption policy
# to accommodate a synthetic CLI recipe. Request/key data stay private on disk.
python3 - "$project" "$projects_root" "$sftp_volume" "$sftp_port" "$sftp_image_id" "$marker" "$secrets_root/id_ed25519.pub" "$secrets_root/sftp-create.json" <<'PYCREATE'
import json,os,pathlib,re,sys,uuid
project,projects,volume,port,image,marker,key_path,target=sys.argv[1:]
assert str(uuid.UUID(project))==project and re.fullmatch(r"sha256:[0-9a-f]{64}",image)
assert volume=="zh-sshkeys-"+project and port.isdecimal() and 1024<=int(port)<=65535
key=pathlib.Path(key_path).read_text().strip()
assert re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]+=* disposable-runtime-fixture",key)
spec={"Image":image,"Env":["PUBLIC_KEY="+key],
 "Labels":{"zawertun.project":project,"zawertun.disposable-test":marker},
 "ExposedPorts":{"2222/tcp":{}},"HostConfig":{
  "NetworkMode":"zawertun-sftp","Binds":[projects+"/"+project+":/srv/files:rw",volume+":/keys"],
  "ReadonlyRootfs":True,"CapDrop":["ALL"],"CapAdd":["CHOWN","DAC_OVERRIDE","SETUID","SETGID","SYS_CHROOT"],
  "SecurityOpt":["no-new-privileges:true"],"Memory":32*1024*1024,"MemorySwap":32*1024*1024,
  "NanoCpus":100000000,"PidsLimit":24,"Tmpfs":{"/tmp":"rw,nosuid,nodev,noexec,size=8m"},
  "PortBindings":{"2222/tcp":[{"HostIp":"127.0.0.1","HostPort":port}]},
  "LogConfig":{"Type":"json-file","Config":{"max-size":"5m","max-file":"2"}},
  "RestartPolicy":{"Name":"no"}}}
with os.fdopen(os.open(target,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600),"w") as output:
    json.dump(spec,output,separators=(",",":"))
PYCREATE
# Match the Rust transport's supported API range 1.44..1.53. Inspect the local
# endpoint; report validated version numbers, never arbitrary daemon metadata.
(umask 077; : > "$secrets_root/engine-version.json")
curl --silent --show-error --fail --noproxy '*' --unix-socket /var/run/docker.sock \
  --connect-timeout 3 --max-time 10 --max-filesize 8192 \
  --output "$secrets_root/engine-version.json" http://localhost/version
selected_api=$(python3 - "$secrets_root/engine-version.json" <<'PYVERSION'
import json,pathlib,re,sys
with pathlib.Path(sys.argv[1]).open("rb") as source:
    raw=source.read(8193)
if len(raw)>8192:
    sys.exit("Docker version response exceeded fixture bound")
try:
    metadata=json.loads(raw)
except (ValueError,TypeError):
    sys.exit("Docker version response was not valid metadata")
versions=[]
for key in ("MinAPIVersion","ApiVersion"):
    value=metadata.get(key)
    if not isinstance(value,str) or not re.fullmatch(r"1\.[0-9]{1,3}",value):
        sys.exit("Docker API version numbers were not valid")
    parsed=tuple(map(int,value.split(".")))
    if f"{parsed[0]}.{parsed[1]}"!=value:
        sys.exit("Docker API version numbers were not canonical")
    versions.append(parsed)
minimum,maximum=versions
selected=min(maximum,(1,53))
if minimum>maximum or selected<max(minimum,(1,44)):
    sys.exit("Disposable Engine API is outside supported policy")
print(f"Disposable Engine API range: minimum={minimum[0]}.{minimum[1]} maximum={maximum[0]}.{maximum[1]} selected={selected[0]}.{selected[1]}",file=sys.stderr)
print(f"{selected[0]}.{selected[1]}")
PYVERSION
)
# No proxy, retries, or alternate Docker host. Preserve rejection details ONLY
# in this private file, then emit fixed categories rather than raw daemon text.
(umask 077; : > "$secrets_root/sftp-create-response.json")
if create_status=$(curl --silent --show-error --fail-with-body --noproxy '*' --unix-socket /var/run/docker.sock \
  --connect-timeout 3 --max-time 30 --max-filesize 8192 \
  --request POST --header 'Content-Type: application/json' \
  --data-binary "@$secrets_root/sftp-create.json" \
  --output "$secrets_root/sftp-create-response.json" --write-out '%{http_code}' \
  "http://localhost/v$selected_api/containers/create?name=zh-sftp-$project"); then
  create_transport=0
else
  create_transport=$?
fi
if [[ $create_transport != 0 || $create_status != 201 ]]; then
  python3 - "$secrets_root/sftp-create-response.json" "$create_status" "$create_transport" <<'PYREJECT'
import json,pathlib,re,sys
with pathlib.Path(sys.argv[1]).open("rb") as source:
    raw=source.read(8193)
text=raw[:8192].decode("utf-8",errors="replace").lower()
categories={
 "version_too_new":("client version", "too new"),
 "api_version":("api version", "client version", "maximum supported", "minimum supported"),
 "json":("invalid json", "cannot unmarshal", "unmarshal", "syntax error", "invalid character", "unknown field"),
 "capability":("capabil", "capadd", "capdrop"),
 "seccomp":("seccomp",),"apparmor":("apparmor",),
 "cgroup":("cgroup",),"ipc":("ipc",),
 "port":("port", "binding"),"network":("network", "endpoint"),
 "image":("image",),
 "invalid_configuration":("invalid", "unsupported", "must be", "unknown"),
}
checks={name:(all(phrase in text for phrase in phrases) if name=="version_too_new" else any(phrase in text for phrase in phrases)) for name,phrases in categories.items()}
checks["response_truncated"]=len(raw)>8192
status=sys.argv[2] if re.fullmatch(r"[0-9]{3}",sys.argv[2]) else "invalid"
transport=int(sys.argv[3]) if re.fullmatch(r"[0-9]{1,3}",sys.argv[3]) else -1
print("SFTP create rejected: "+json.dumps({"http_status":status,"curl_status":transport,"categories":checks},sort_keys=True),file=sys.stderr)
PYREJECT
  exit 1
fi
sftp_container_id=$(python3 - "$secrets_root/sftp-create-response.json" <<'PYCREATED'
import json,pathlib,re,sys
response=json.loads(pathlib.Path(sys.argv[1]).read_text())
identifier=response.get("Id")
if not isinstance(identifier,str) or not re.fullmatch(r"[0-9a-f]{64}",identifier):
    sys.exit("Disposable SFTP create did not confirm an immutable container ID")
print(identifier)
PYCREATED
)
# Initialize real network/volume metadata before the writer-lock exercise.
# No SSH client is ever connected. Confirm exact ownership before mutation.
actual=$(docker inspect "$sftp_container_id" --format '{{.Id}}:{{.Name}}:{{.Image}}:{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.project"}}')
if [[ $actual != "$sftp_container_id:/zh-sftp-$project:$sftp_image_id:$marker:$project" ]]; then
  echo 'Refusing to start SFTP without exact disposable fixture identity.' >&2; exit 1
fi
docker start "$sftp_container_id" >/dev/null
[[ $(docker inspect "$sftp_container_id" --format '{{.State.Running}}') == true ]] || exit 1
sftp_keys_ready=false
for _ in {1..30}; do
  if docker exec "$sftp_container_id" sh -c 'test -s /keys/ssh_host_ed25519_key && test -s /keys/authorized_keys' >/dev/null 2>&1; then
    sftp_keys_ready=true; break
  fi
  sleep 0.1
done
if ! "$sftp_keys_ready"; then
  echo 'Disposable native SFTP key initialization did not finish.' >&2; exit 1
fi
docker stop --time 5 "$sftp_container_id" >/dev/null
await_stopped_fixture "$sftp_container_id" "$sftp_network_id"
[[ $(docker inspect "$sftp_container_id" --format '{{.State.Running}}') == false ]] || exit 1
export ZAWERTUN_TEST_SFTP_IMAGE_ID="$sftp_image_id"
export ZAWERTUN_TEST_SFTP_CONTAINER_ID="$sftp_container_id"
export ZAWERTUN_TEST_SFTP_NETWORK_ID="$sftp_network_id"
export ZAWERTUN_TEST_SFTP_PORT="$sftp_port"
export ZAWERTUN_AUDIT_SECRETS_ROOT="$secrets_root"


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
python3 - "$project" "$owner" "$container_id" "$root/apps/backend/src/sftpConfiguration.ts" "$sftp_image_id" "$sftp_network_id" "$sftp_container_id" "$sftp_port" "$secrets_root/id_ed25519.pub" > "$lab_root/runtime.sql" <<'PYSQL'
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
sftp_image,sftp_network,sftp_container,sftp_port,key_path=sys.argv[5:]
assert re.fullmatch(r"sha256:[0-9a-f]{64}",sftp_image)
assert re.fullmatch(r"[0-9a-f]{64}",sftp_network) and re.fullmatch(r"[0-9a-f]{64}",sftp_container)
assert sftp_port.isdecimal() and 1024<=int(sftp_port)<=65535
key=pathlib.Path(key_path).read_text().strip()
assert re.fullmatch(r"ssh-ed25519 [A-Za-z0-9+/]+=* disposable-runtime-fixture",key)
generation=str(uuid.uuid4())
print(f"UPDATE projects SET sftp_port={sftp_port} WHERE id='{project}';")
print(f"INSERT INTO project_sftp_configuration(project_id,owner_id,generation,state,restore_mode,desired_public_key,expected_image_id,network_name,expected_network_id,applied_public_key,applied_image_id,applied_network_name,applied_network_id,container_id,port) VALUES('{project}','{owner}','{generation}','applied',true,'{key}','{sftp_image}','zawertun-sftp','{sftp_network}','{key}','{sftp_image}','zawertun-sftp','{sftp_network}','{sftp_container}',{sftp_port});")
PYSQL
# Independently approved PHP recipe from platform fixture inputs, never inspect.
python3 - "$root/apps/backend/src/runtimeConfiguration.ts" "$project" "$owner" "$container_id" "$image_id" "$network_id" >> "$lab_root/runtime.sql" <<'PYPHP'
import pathlib,re,sys,uuid
text=pathlib.Path(sys.argv[1]).read_text()
if len(text)>65536:
    sys.exit("Private runtime schema source exceeds fixture bound")
literals=re.findall(r"(?m)^export const runtimeConfigurationMigration=`([^`]*)`;",text)
if len(literals)!=1 or "${" in literals[0] or chr(92) in literals[0] or not literals[0].strip().startswith("CREATE TABLE IF NOT EXISTS project_runtime_configuration("):
    sys.exit("Expected plain production runtime migration")
project,owner,container,image,network=sys.argv[2:]
assert str(uuid.UUID(project))==project and str(uuid.UUID(owner))==owner
assert re.fullmatch(r"[0-9a-f]{64}",container) and re.fullmatch(r"[0-9a-f]{64}",network)
assert re.fullmatch(r"sha256:[0-9a-f]{64}",image)
print(literals[0])
print(f"INSERT INTO project_runtime_configuration(project_id,owner_id,generation,state,start_requested,expected_runtime,expected_slug,expected_memory_mb,expected_nano_cpus,expected_pids_limit,expected_image_id,expected_network_id,applied_runtime,applied_slug,applied_memory_mb,applied_nano_cpus,applied_pids_limit,applied_image_id,applied_network_id,container_id) VALUES('{project}','{owner}','{uuid.uuid4()}','applied',true,'php','ci-php-lab',128,250000000,64,'{image}','{network}','php','ci-php-lab',128,250000000,64,'{image}','{network}','{container}');")
PYPHP
cat rust/crates/runtime-store/migrations/001_create_intents.sql >> "$lab_root/runtime.sql"
printf "INSERT INTO rust_project_intents(project_id,epoch,revision,desired) VALUES('%s','%s',0,'enabled');\n" "$project" "$project" >> "$lab_root/runtime.sql"
# Restricted SQL identity for the backend HTTP reader on the private lab socket.
cat >> "$lab_root/runtime.sql" <<'SQLROUTE'
CREATE ROLE zh_route_reader LOGIN CONNECTION LIMIT 1;
ALTER ROLE zh_route_reader SET statement_timeout = '3s';
GRANT SELECT (id,user_id,container_id,runtime,execution_mode,status,slug) ON projects TO zh_route_reader;
GRANT SELECT (id,disabled,banned,banned_until) ON users TO zh_route_reader;
GRANT SELECT (project_id,epoch,revision,desired) ON rust_project_intents TO zh_route_reader;
SQLROUTE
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
await_stopped_fixture "$container_id" "$network_id"
[[ $(docker inspect "$container_id" --format '{{.State.Running}}') == false ]] || exit 1
if [[ ${ZAWERTUN_TEST_CRASH_DRAIN:-0} == 1 || ${ZAWERTUN_TEST_CRASH_RUNNING:-0} == 1 ]]; then
  # The normal lifecycle runs separately. This fresh fixture never clears
  # the dirty marker or reuses an earlier manager's socket directory.
  unset ZAWERTUN_TEST_IDLE_SECONDS
  "$runtime_binary" --exercise-php-runtime /var/run/docker.sock > "$lab_root/writer.log" &
  terminal_pid=$!
  (
    unset ZAWERTUN_AUDIT_DATABASE_URL
    cd apps/backend
    timeout --kill-after=5s 135s node --import tsx test/runtimeCrash.integration.mjs
  )
  state() {
    docker inspect "$container_id" --format '{{.Id}}:{{.State.Running}}:{{.State.StartedAt}}:{{.State.Pid}}'
  }
  before=$(state)
  [[ $before == "$container_id:true:"* ]]
  fence=$(stat -c '%d:%i' "$lab_root/runtime-recovery.required")
  if timeout 20s "$runtime_binary" --exercise-php-runtime /var/run/docker.sock > "$lab_root/contender.log" 2>&1; then
    echo 'Second manager acquired the active writer lease.' >&2; exit 1
  fi
  grep -Fq 'disposable writer lease unavailable' "$lab_root/contender.log"
  kill -KILL "$terminal_pid"
  killed=0
  wait "$terminal_pid" || killed=$?
  terminal_pid=
  [[ $killed == 137 && $(state) == "$before" ]]
  if timeout 20s "$runtime_binary" --exercise-php-runtime /var/run/docker.sock > "$lab_root/fenced.log" 2>&1; then
    echo 'Restart admitted a writer with unresolved leases.' >&2; exit 1
  fi
  grep -Fq 'disposable runtime recovery required' "$lab_root/fenced.log"
  if [[ ${ZAWERTUN_TEST_CRASH_RUNNING:-0} == 1 ]]; then
    result=$(timeout 45s "$runtime_binary" --audit-running-recovery /var/run/docker.sock)
    [[ $result == 'recovered_running=1 fence_retained=true writer_ready=false host_attestation=false' ]]
    echo 'Verified reconstruction of the running project under the original recovery fence.'
  else
    result=$(timeout 45s "$runtime_binary" --audit-pending-stop /var/run/docker.sock)
    [[ $result == 'manual_stop_pending=1 fence_retained=true writer_ready=false host_attestation=false' ]]
    echo 'Verified pending manual stop after manager crash.'
  fi
  [[ $(state) == "$before" && $(stat -c '%d:%i' "$lab_root/runtime-recovery.required") == "$fence" ]]
  [[ $(docker inspect "$sftp_container_id" --format '{{.State.Running}}') == false ]]
  probe_php
  echo 'Verified SIGKILL with an outstanding lease, exclusive writer, persistent fence and unchanged PHP process.'
  exit 0
fi
# Only the gateway socket directory is mounted. No project network, runtime
# control socket, manager credentials or backend source enters the edge.
# The crash fixtures above deliberately interrupt the first HTTP session.
# Exercise the complete idle cycle only in the uninterrupted lab.
export ZAWERTUN_TEST_IDLE_SECONDS=${ZAWERTUN_TEST_IDLE_SECONDS:-60}
case "$ZAWERTUN_TEST_IDLE_SECONDS" in 60|600) ;; *) exit 64 ;; esac
edge_image=$(awk '/^FROM caddy:/{print $2}' infra/caddy/Dockerfile)
[[ $edge_image =~ ^caddy:[a-z0-9.-]+@sha256:[0-9a-f]{64}$ ]]
ZAWERTUN_LAB_DOCKER_TIMEOUT_SECONDS=120 docker pull "$edge_image" >/dev/null
mkdir -m 700 "$lab_root/reader"
(
  unset ZAWERTUN_AUDIT_DATABASE_URL
  cd apps/backend
  node --import tsx --input-type=module <<'JS'
import {managedPhpSite} from './src/projectProxy.ts';
const block=managedPhpSite({id:process.env.ZAWERTUN_TEST_PROJECT,slug:'ci-php-lab',
 runtime:'php',execution_mode:'docker',status:'running'},'example.test');
if(!block)throw Error('Missing private route');
console.log('{\n admin off\n auto_https off\n http_port 8080\n}\n'+block);
JS
) > "$lab_root/Caddyfile"
edge_probe() {
  ZAWERTUN_LAB_DOCKER_TIMEOUT_SECONDS=65 docker run --pull=never --rm --network none --read-only \
    --cap-drop ALL --security-opt=no-new-privileges \
    --pids-limit=48 --cpus=0.5 --memory=96m --memory-swap=96m --user "$(id -u):$(id -g)" \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,size=8m,mode=1777 \
    --tmpfs /data:rw,noexec,nosuid,nodev,size=1m --tmpfs /config:rw,noexec,nosuid,nodev,size=1m \
    --mount "type=bind,src=$lab_root/reader,dst=/run/zh-gateway,readonly" \
    --mount "type=bind,src=$lab_root/Caddyfile,dst=/etc/caddy/Caddyfile,readonly" \
    --mount "type=bind,src=$root/tests/caddy-runtime-probe.sh,dst=/probe.sh,readonly" \
    --entrypoint /bin/sh "$edge_image" /probe.sh "$1"
}
edge_probe absent
(
  unset ZAWERTUN_AUDIT_DATABASE_URL
  for _ in {1..600}; do
    if [[ -f $lab_root/edge-ready ]]; then
      edge_probe ready
      # Keep the published route and gateway alive across revocation. Only
      # the fixture controller can change SQL, never the reader or Caddy.
      set_owner_disabled() {
        local changed
        changed=$(docker exec "$postgres_id" psql -XAtq -v ON_ERROR_STOP=1 \
          -h /run/zh-postgres -U zawertun -d zawertun_runtime_exercise_test \
          -c "UPDATE users SET disabled=$1 WHERE id='$owner' AND disabled IS NOT $1 RETURNING id")
        [[ $changed == "$owner" ]] || exit 1
      }
      set_owner_disabled true
      edge_probe blocked
      set_owner_disabled false
      (umask 077; set -C; : > "$lab_root/edge-finished")
      exit 0
    fi
    sleep .1
  done
  exit 1
) &
edge_pid=$!
# The separate terminal fixture cannot read the manager's database URL.
(
  unset ZAWERTUN_AUDIT_DATABASE_URL
  cd apps/backend
  exec timeout --kill-after=5s "$((170+ZAWERTUN_TEST_IDLE_SECONDS+45))s" node --import tsx test/terminalDocker.integration.ts --managed
) &
terminal_pid=$!
exercise_result=$(timeout --kill-after=10s "$((180+ZAWERTUN_TEST_IDLE_SECONDS+45))s" "$runtime_binary" --exercise-php-runtime /var/run/docker.sock)
wait "$edge_pid"
edge_pid=
wait "$terminal_pid"
terminal_pid=
[[ $exercise_result == 'php_runtime_exercised=1 writer_ready=false host_attestation=false' ]] || {
  echo 'Rust executable did not complete its bounded runtime exercise.' >&2; exit 1;
}
[[ $(docker inspect "$container_id" --format '{{.State.Running}}') == false ]] || {
  echo 'Runtime exercise did not leave its PHP fixture stopped.' >&2; exit 1;
}
[[ $(docker inspect "$sftp_container_id" --format '{{.State.Running}}') == false ]] || {
  echo 'Runtime exercise unexpectedly started its SFTP companion.' >&2; exit 1;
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

approved_result=$(timeout --kill-after=5s 45s "$runtime_binary" --audit-approved-php /var/run/docker.sock)
[[ $approved_result == 'php_metadata_verified=1 running=0 writer_ready=false host_attestation=false' ]] || {
  echo 'Applied private PHP recipe audit failed.' >&2; exit 1;
}
echo 'Verified applied private PHP recipe through actual SQLx and Docker executable audit.'
# A weaker but internally consistent private recipe must still disagree with
# the actual runtime; this is a read-only refusal, not an automatic repair.
docker exec "$postgres_id" psql -X -v ON_ERROR_STOP=1 -h /run/zh-postgres -U zawertun -d zawertun_runtime_exercise_test \
  -c 'UPDATE project_runtime_configuration SET expected_nano_cpus=125000000,applied_nano_cpus=125000000' >/dev/null
if timeout --kill-after=5s 45s "$runtime_binary" --audit-approved-php /var/run/docker.sock > "$secrets_root/approved-rejection.log" 2>&1; then
  echo 'Applied PHP recipe drift was unexpectedly accepted.' >&2; exit 1
fi
if ! grep -Fq 'PHP audit rejected: Policy' "$secrets_root/approved-rejection.log"; then
  echo 'Applied PHP recipe rejection was not the expected policy refusal.' >&2; exit 1
fi
docker exec "$postgres_id" psql -X -v ON_ERROR_STOP=1 -h /run/zh-postgres -U zawertun -d zawertun_runtime_exercise_test \
  -c 'UPDATE project_runtime_configuration SET expected_nano_cpus=250000000,applied_nano_cpus=250000000' >/dev/null
[[ $(docker inspect "$container_id" --format '{{.State.Running}}') == false ]] || {
  echo 'Read-only approved audit changed PHP runtime state.' >&2; exit 1
}
echo 'Verified applied PHP recipe drift refusal without runtime mutation.'
# Restart under the original dirty marker. Interrupt the reader only after
# it has rebuilt the stopped fleet and verified the PostgreSQL intent.
python3 - "$runtime_binary" <<'PYRECOVERY'
import os, select, signal, subprocess, sys
cmd = [sys.argv[1], "--audit-stopped-recovery", "/var/run/docker.sock"]
with subprocess.Popen(cmd, stdout=subprocess.PIPE,
                      env=dict(os.environ, ZAWERTUN_TEST_PAUSE_RECOVERY="1")) as reader:
    try:
        if not select.select([reader.stdout], [], [], 45)[0] or reader.stdout.readline() != b"recovery_pending_activation=false writer_lock_held=true\n":
            raise SystemExit("Stopped fleet recovery did not reach the protected checkpoint")
        second = subprocess.run(cmd, capture_output=True, timeout=10)
        if second.returncode == 0 or b"disposable writer lease unavailable" not in second.stderr:
            raise SystemExit("Concurrent reconstruction did not refuse on the writer lock")
    finally:
        reader.kill()
        reader.wait(timeout=5)
    if reader.returncode != -signal.SIGKILL:
        raise SystemExit("Recovery process did not terminate by SIGKILL")
PYRECOVERY
recovery_result=$(timeout --kill-after=5s 45s "$runtime_binary" --audit-stopped-recovery /var/run/docker.sock)
[[ $recovery_result == 'recovered_manual_stop=1 fence_retained=true writer_ready=false host_attestation=false' ]] || {
  echo 'Recovery failed to reconstruct manual stop after process kill.' >&2; exit 1;
}
printf '%s\n' "$recovery_result"
# Kernel lease release is not evidence that old user operations ended. Even a
# successfully exited lab retains its dirty marker until independent teardown.
if timeout --kill-after=5s 45s "$runtime_binary" --exercise-php-runtime /var/run/docker.sock > "$secrets_root/recovery-refusal.log" 2>&1; then
  echo 'Repeated runtime activation unexpectedly bypassed recovery fence.' >&2; exit 1
fi
if ! grep -Fq 'disposable runtime recovery required' "$secrets_root/recovery-refusal.log"; then
  echo 'Repeated runtime activation was not refused by the recovery fence.' >&2; exit 1
fi
for owned_id in "$container_id" "$sftp_container_id"; do
  [[ $(docker inspect "$owned_id" --format '{{.State.Running}}') == false ]] || {
    echo 'Recovery refusal changed a stopped runtime.' >&2; exit 1
  }
done
echo 'Verified persistent recovery refusal after writer lease release without runtime mutation.'

# Reproduce the gap between a committed stop and an actual Docker stop.
# Only the disposable lab driver constructs this out-of-sync state.
identity=$(docker inspect "$container_id" --format '{{.Id}}:{{.Name}}:{{.Image}}:{{index .Config.Labels "zawertun.disposable-test"}}:{{index .Config.Labels "zawertun.project"}}')
[[ $identity == "$container_id:/zh-p-$project:$image_id:$marker:$project" ]] || exit 1
docker start "$container_id" >/dev/null
probe_php
before=$(docker inspect "$container_id" --format '{{.State.StartedAt}}:{{.State.Pid}}')
python3 - "$runtime_binary" "$container_id" <<'PYACTIVE'
import select, subprocess, sys
cmd = [sys.argv[1], "--audit-pending-stop", "/var/run/docker.sock"]
with subprocess.Popen(["docker", "exec", "-i", "--user", "1000:1000", sys.argv[2], "sh"],
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as shell:
    def probe():
        shell.stdin.write(b"echo alive\n")
        if not select.select([shell.stdout], [], [], 10)[0] or shell.stdout.readline() != b"alive\n":
            raise SystemExit("Recovery lost the surviving shell")
    try:
        probe()
        refused = subprocess.run([cmd[0], "--audit-stopped-recovery", cmd[2]], capture_output=True, timeout=45)
        if refused.returncode == 0 or b"unexpected disposable PHP ownership or state" not in refused.stderr:
            raise SystemExit("Stopped-only recovery did not reject a surviving PHP process")
        result = subprocess.check_output(cmd, timeout=45).decode().strip()
        if result != "manual_stop_pending=1 fence_retained=true writer_ready=false host_attestation=false":
            raise SystemExit("Recovery did not preserve the pending manual stop")
        probe()
        shell.stdin.write(b"exit 0\n")
        if shell.wait(timeout=10) != 0:
            raise SystemExit("Surviving shell failed to exit normally")
        print(result)
    finally:
        if shell.poll() is None:
            shell.kill()
PYACTIVE
[[ $(docker inspect "$container_id" --format '{{.State.StartedAt}}:{{.State.Pid}}') == "$before" ]] || exit 1
docker stop --time 5 "$container_id" >/dev/null
await_stopped_fixture "$container_id" "$network_id"
[[ $(timeout --kill-after=5s 45s "$runtime_binary" --audit-stopped-recovery /var/run/docker.sock) == "$recovery_result" ]] || exit 1
echo 'Verified pending manual stop, uninterrupted shell and unchanged PHP process during fenced reconstruction.'
