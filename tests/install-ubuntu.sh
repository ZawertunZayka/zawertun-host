#!/bin/bash
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
installer=$root/scripts/install-ubuntu.sh
guard=$root/infra/ubuntu/network-guard.sh
compose_override=$root/infra/ubuntu/compose.override.yaml
storage_unit=$root/infra/ubuntu/zawertun-storage.service
host_guard_unit=$root/infra/ubuntu/zawertun-host-guard.service
host_unit=$root/infra/ubuntu/zawertun-host.service
backup_unit=$root/infra/systemd/zawertun-backup.service
temporary=$(mktemp -d)
trap 'python3 -c "import shutil,sys;shutil.rmtree(sys.argv[1],ignore_errors=True)" "$temporary"' EXIT

for file in "$installer" "$guard" "$0"; do bash -n "$file"; done
"$installer" --help >/dev/null
grep -Fq 'COMPOSE_PROFILES=tunnel,telegram docker compose config --format json' "$installer"
grep -Fq -- '--resolve localhost:8443:127.0.0.1 --insecure https://localhost:8443/api/health' "$installer"
! grep -Fq 'ExecStartPre=' "$storage_unit"
grep -Fq 'CapabilityBoundingSet=CAP_NET_ADMIN' "$host_guard_unit"
grep -Fq 'AmbientCapabilities=CAP_NET_ADMIN' "$host_guard_unit"
grep -Fq 'ExecStart=/usr/bin/docker compose up -d --wait --wait-timeout 180' "$host_unit"
grep -Fq 'After=docker.service zawertun-host.service' "$backup_unit"
grep -Fq 'apparmor=docker-default' "$compose_override"
! grep -Fq 'no-new-privileges:true' "$compose_override"
python3 - "$installer" <<'PY'
from pathlib import Path
import sys
text=Path(sys.argv[1]).read_text()
prepare=text.split('prepare() {',1)[1].split('\n}\n\nstart_stack()',1)[0]
assert prepare.index('install -d -m 700 backups/system') < prepare.index('mktemp -d "$ROOT/backups/system/ubuntu-XXXXXXXX"')
PY
grep -Fq '"tunnel", "--metrics", "0.0.0.0:20241"' "$root/docker-compose.yml"
grep -Fq '"127.0.0.1:20241:20241"' "$root/docker-compose.yml"
grep -Fq 'POSTGRES_HOST_AUTH_METHOD: scram-sha-256' "$root/docker-compose.yml"
grep -Fq 'mariadb --protocol=socket -uroot' "$root/docker-compose.yml"
grep -Fq 'information_schema.ENGINES' "$root/docker-compose.yml"
[[ $(grep -Fc 'mariadb_socket:/run/mysqld' "$root/docker-compose.yml") == 2 ]]
! grep -Fq 'MARIADB_ROOT_HOST' "$root/docker-compose.yml"
grep -Fq "socketPath:'/run/mysqld/mysqld.sock'" "$root/apps/backend/src/db.ts"
grep -Fq 'docker compose --profile '\''*'\'' up -d --wait --wait-timeout 180' "$root/scripts/backup.sh"
grep -Fq 'docker kill --signal=USR1 zh-caddy' "$root/scripts/backup.sh"
if grep -Eq '"(0\.0\.0\.0|\[::\]):20241:20241"' "$root/docker-compose.yml"; then
  echo 'Cloudflare metrics must not be published on a public interface.' >&2
  exit 1
fi

for release in noble resolute; do
  version=24.04; [[ $release == resolute ]] && version=26.04
  cat > "$temporary/os-release" <<EOF
ID=ubuntu
NAME="Ubuntu"
VERSION_ID="$version"
VERSION_CODENAME=$release
UBUNTU_CODENAME=$release
EOF
  output=$("$installer" --plan --os-release "$temporary/os-release")
  [[ $output == *"Ubuntu Server $version ($release)"* ]]
  [[ $output == *'Compose V2.40.3'* ]]
done

cat > "$temporary/os-release" <<'EOF'
ID=ubuntu
VERSION_ID="22.04"
VERSION_CODENAME=jammy
EOF
if "$installer" --plan --os-release "$temporary/os-release" >"$temporary/out" 2>"$temporary/error"; then
  echo 'Unsupported Ubuntu release passed --plan.' >&2
  exit 1
fi
grep -Fq 'Supported releases are Ubuntu Server 24.04 LTS and 26.04 LTS.' "$temporary/error"

# Exercise the exact firewall commands with harmless PATH shims; no host iptables
# or network state is changed by this test.
mkdir "$temporary/bin"
for tool in iptables ip6tables; do
  cat > "$temporary/bin/$tool" <<'SHIM'
#!/bin/bash
printf '%s\n' "${0##*/} $*" >> "$ZAWERTUN_FIREWALL_TRACE"
for arg in "$@"; do [[ $arg == -C ]] && exit 1; done
exit 0
SHIM
  cat > "$temporary/bin/$tool-restore" <<'SHIM'
#!/bin/bash
set -eu
[[ "$*" == '-w --noflush' ]]
while IFS= read -r line; do
  printf '%s\n' "${0##*/} $* $line" >> "$ZAWERTUN_FIREWALL_TRACE"
done
SHIM
  chmod 755 "$temporary/bin/$tool" "$temporary/bin/$tool-restore"
done
export PATH="$temporary/bin:$PATH"
export ZAWERTUN_FIREWALL_TRACE="$temporary/firewall.log"
"$guard" install-pre-docker
grep -Fq 'iptables-restore -w --noflush -I INPUT 1 -i zh+ -m comment --comment zawertun-project-host-deny -j DROP' "$ZAWERTUN_FIREWALL_TRACE"
grep -Fq 'iptables-restore -w --noflush -I INPUT 1 -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT' "$ZAWERTUN_FIREWALL_TRACE"
if grep -Fq 'DOCKER-USER' "$ZAWERTUN_FIREWALL_TRACE"; then
  echo 'Pre-Docker guard must not depend on chains Docker has not created.' >&2
  exit 1
fi
: > "$ZAWERTUN_FIREWALL_TRACE"
"$guard" install
grep -Fq 'iptables-restore -w --noflush -A ZAWERTUN-ISOLATION -i zh+ ! -o zh+ -j DROP' "$ZAWERTUN_FIREWALL_TRACE"
while IFS= read -r rule; do
  if [[ $rule == *ZAWERTUN-ISOLATION* && $rule == *'-o zh+'* && $rule == *'-j DROP'* && $rule != *'! -o zh+'* ]]; then
    echo 'Guard must not drop forwarded traffic to project networks; Caddy uses this path.' >&2
    exit 1
  fi
done < "$ZAWERTUN_FIREWALL_TRACE"
for protocol in iptables ip6tables; do
  [[ $(grep -Fxc "$protocol-restore -w --noflush *filter" "$ZAWERTUN_FIREWALL_TRACE") == 1 ]]
  [[ $(grep -Fxc "$protocol-restore -w --noflush COMMIT" "$ZAWERTUN_FIREWALL_TRACE") == 1 ]]
  grep -Fq "$protocol-restore -w --noflush -A ZAWERTUN-ISOLATION -i zh+ ! -o zh+ -j DROP" "$ZAWERTUN_FIREWALL_TRACE"
  grep -Fq "$protocol-restore -w --noflush -I INPUT 1 -i zh+" "$ZAWERTUN_FIREWALL_TRACE"
  drop_line=$(grep -nF "$protocol-restore -w --noflush -I INPUT 1 -i zh+ -m comment --comment zawertun-project-host-deny -j DROP" "$ZAWERTUN_FIREWALL_TRACE" | cut -d: -f1)
  established_line=$(grep -nF "$protocol-restore -w --noflush -I INPUT 1 -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT" "$ZAWERTUN_FIREWALL_TRACE" | cut -d: -f1)
  if (( established_line <= drop_line )); then
    echo "Established host replies must be inserted after the container-to-host deny for $protocol." >&2
    exit 1
  fi
  grep -Fq "$protocol-restore -w --noflush -I DOCKER-USER 1 -j ZAWERTUN-ISOLATION" "$ZAWERTUN_FIREWALL_TRACE"
done
if grep -Eq '^ExecStop(Post)?=.*guard remove' "$host_guard_unit" "$root/infra/ubuntu/zawertun-network-guard.service"; then
  echo 'Ordinary service stop must preserve network isolation.' >&2
  exit 1
fi
echo 'PASS Ubuntu clean-host installer plan, release gates, and firewall ordering without host mutation.'

# Run the real rollback control flow with filesystem-root checks omitted and
# every mutating primitive shimmed. No systemd, Docker or host policy is touched.
python3 - "$installer" "$temporary/rollback-functions.sh" <<'PY'
from pathlib import Path
import sys
text=Path(sys.argv[1]).read_text()
helpers=text.split('rollback_docker() {',1)[1].split('\nrollback() {',1)[0]
flow=text.split('\nrollback() {',1)[1].split('\n}\n\ncase "$action"',1)[0]
flow=flow.split('  cd "$ROOT"\n',1)[1]
# Substitute the sole absolute mutating helper path, preserving its arguments.
flow=flow.replace('/usr/local/libexec/zawertun-network-guard remove','rollback_test_guard remove')
record='record_platform_start_attempted() {'+text.split('record_platform_start_attempted() {',1)[1].split('\n}\n\nstart_stack()',1)[0]+'\n}\n'
startup_body=text.split('start_stack() {',1)[1].split('\n}\n',1)[0]
Path(sys.argv[2]).write_text(record+'\nstart_stack() {'+startup_body+'\n}\nrollback_docker() {'+helpers+'\nrollback_test_flow() {\n'+flow+'\n}\n')
assert flow.index('rollback_runtime_preflight') < flow.index('systemctl stop')
assert flow.index('rollback_quiesce_runtime') < flow.index('systemctl stop zawertun-network-guard.service')
assert flow.index('rollback_quiesce_runtime') < flow.index('rollback_test_guard remove')
assert text.index("printf 'docker-install-attempted\\n'") < text.index('    docker-ce docker-ce-cli containerd.io docker-buildx-plugin')
startup=text.split('start_stack() {',1)[1].split('\n}\n',1)[0]
assert startup.index('record_platform_start_attempted') < startup.index('docker compose up')
assert startup.index('record_platform_start_attempted') < startup.index('systemctl enable --now zawertun-host.service')
PY

mkdir "$temporary/rollback-bin"
cat > "$temporary/rollback-bin/docker" <<'SHIM'
#!/bin/bash
set -eu
[[ ${DOCKER_HOST+x} != x && ${DOCKER_CONTEXT+x} != x && ${DOCKER_TLS_VERIFY+x} != x && ${DOCKER_CERT_PATH+x} != x ]]
[[ $1 == --host && $2 == unix:///var/run/docker.sock ]]
shift 2
printf 'docker %s\n' "$*" >> "$ROLLBACK_TRACE"
case "$1" in
  info) [[ $LAB_DAEMON == available ]] || exit 1; printf '29.10.1\n';;
  ps)
    [[ $LAB_INVENTORY != unavailable ]] || exit 1
    if [[ $* == *label=zawertun.project* ]]; then
      if [[ $LAB_INVENTORY == managed || $LAB_INVENTORY == stopped-managed ||
            ( $LAB_INVENTORY == raced-managed && -f $ROLLBACK_LAB/quiesced ) ]]; then printf '%064d\n' 1; fi
    elif [[ $* == *'name=^/zh-(backend|runtime|telegram-bot)$'* ]]; then
      [[ $LAB_INVENTORY != manual-writer ]] || printf '%064d\n' 5
    elif [[ $* == *name=* ]]; then
      [[ $LAB_INVENTORY != unlabelled-managed ]] || printf '%064d\n' 2
    elif [[ $* == *label=com.docker.compose.service=* ]]; then
      [[ $LAB_INVENTORY != compose-writer ]] || printf '%064d\n' 6
    elif [[ $* == 'ps -aq --no-trunc' ]]; then
      [[ $LAB_INVENTORY != compose ]] || printf '%064d\n' 3
    elif [[ $* == 'ps -q --no-trunc' ]]; then
      [[ $LAB_INVENTORY != foreign-running ]] || printf '%064d\n' 4
    else exit 97; fi;;
  compose)
    [[ $* == 'compose --profile * stop' ]] || exit 98
    [[ $LAB_COMPOSE != failure ]] || exit 1;;
  *) exit 99;;
esac
SHIM
chmod 755 "$temporary/rollback-bin/docker"

cat > "$temporary/rollback-case.sh" <<'CASES'
#!/bin/bash
set -euo pipefail
source "$ROLLBACK_FUNCTIONS"
ROOT=$ROLLBACK_LAB/root
rollback_dir=$ROOT/backups/system/ubuntu-fixture
mkdir -p "$rollback_dir" "$ROOT/test-data"
: > "$rollback_dir/state.tsv"
if [[ $LAB_STAGE == global-platform-started ]]; then
  printf 'docker-install-attempted\n' > "$rollback_dir/installer-stage"
  printf 'platform-start-attempted\n' > "$ROOT/backups/system/platform-start-attempted"
else
  [[ $LAB_STAGE == absent ]] || printf '%s\n' "$LAB_STAGE" > "$rollback_dir/installer-stage"
fi
die() { printf '%s\n' "$*" >&2; exit 1; }
# Only host primitives are replaced. Inventory/decision/order use production code.
command() {
  if [[ ${1:-} == -v && ( ${2:-} == docker || ${2:-} == dockerd ) && $LAB_DOCKER_BIN == absent ]]; then return 1; fi
  builtin command "$@"
}
systemctl() {
  printf 'systemctl %s\n' "$*" >> "$ROLLBACK_TRACE"
  if [[ $* == 'is-active --quiet docker.service' ]]; then [[ $LAB_DAEMON == available ]]; return; fi
  if [[ $* == 'is-active docker.service' ]]; then
    if [[ $LAB_DAEMON == activating ]]; then printf 'activating\n'; else printf 'inactive\n'; fi
    return 3
  fi
  if [[ $* == 'stop zawertun-cloudflared.service '* ]]; then : > "$ROLLBACK_LAB/quiesced"; fi
}
rollback_test_guard() { printf 'guard %s\n' "$*" >> "$ROLLBACK_TRACE"; }
rollback_daemon_socket_absent() { [[ $LAB_SOCKET == absent ]]; }
eval "$(declare -f rollback_data_paths_empty | sed '1s/rollback_data_paths_empty/rollback_data_paths_empty_actual/')"
rollback_data_paths_empty() {
  [[ $* == "/etc/docker/daemon.json /var/lib/docker /var/lib/containerd $ROOT/data/projects $ROOT/data/images" ]]
  if [[ $LAB_DATA == present ]]; then : > "$ROOT/test-data/existing-image.img"; fi
  rollback_data_paths_empty_actual "$ROOT/daemon.json" "$ROOT/test-data"
}
mktemp() { printf '%s\n' "$ROLLBACK_LAB/no-host-mutation-tmp"; }
export DOCKER_HOST=tcp://must-not-target.invalid:2375 DOCKER_CONTEXT=must-not-target \
  DOCKER_TLS_VERIFY=1 DOCKER_CERT_PATH=/must-not-read
rollback_test_flow
CASES
chmod 755 "$temporary/rollback-case.sh"
export ROLLBACK_FUNCTIONS="$temporary/rollback-functions.sh"
export PATH="$temporary/rollback-bin:$PATH"

rollback_case() {
  local name=$1 expected=$2 daemon=$3 inventory=$4 stage=$5 binary=${6:-present} data=${7:-empty} socket=${8:-absent} compose=${9:-success}
  export ROLLBACK_LAB="$temporary/rollback-$name" ROLLBACK_TRACE="$temporary/rollback-$name.trace"
  mkdir "$ROLLBACK_LAB"
  : > "$ROLLBACK_TRACE"
  if LAB_DAEMON=$daemon LAB_INVENTORY=$inventory LAB_STAGE=$stage LAB_DOCKER_BIN=$binary \
      LAB_DATA=$data LAB_SOCKET=$socket LAB_COMPOSE=$compose \
      bash "$temporary/rollback-case.sh" >"$ROLLBACK_LAB/out" 2>"$ROLLBACK_LAB/error"; then
    [[ $expected == success ]] || { cat "$ROLLBACK_LAB/error" >&2; echo "Unsafe rollback allowed: $name" >&2; exit 1; }
    grep -Fq 'guard remove' "$ROLLBACK_TRACE"
  else
    [[ $expected == refusal ]] || { cat "$ROLLBACK_LAB/error" >&2; echo "Safe rollback failed: $name" >&2; exit 1; }
    grep -Fq 'rollback refused' "$ROLLBACK_LAB/error" || grep -Fq 'Rollback refused' "$ROLLBACK_LAB/error"
    ! grep -Eq 'guard remove|systemctl (restart|disable|daemon-reload)|systemctl stop zawertun-network-guard|docker (rm|stop|restart)' "$ROLLBACK_TRACE"
    if [[ $name == running || $name == stopped || $name == unavailable || $name == labels-lost ||
          $name == inventory-failed || $name == ambiguous-old-snapshot || $name == early-* ||
          $name == app-started-* || $name == unknown-stage || $name == legacy-healthy || $name == manual-writer || $name == compose-writer ]]; then
      ! grep -Fq 'systemctl stop' "$ROLLBACK_TRACE"
    fi
    if [[ $name == app-started-* || $name == unknown-stage || $name == legacy-healthy ]]; then
      [[ ! -s $ROLLBACK_TRACE ]] || { echo "Late-stage rollback performed a host/Docker action: $name" >&2; exit 1; }
    fi
  fi
}
rollback_case app-started-snapshot refusal available empty platform-start-attempted
rollback_case app-started-global refusal available empty global-platform-started
rollback_case unknown-stage refusal available empty future-stage
rollback_case legacy-healthy refusal available empty absent
rollback_case manual-writer refusal available manual-writer docker-install-attempted
rollback_case compose-writer refusal available compose-writer docker-install-attempted
rollback_case running refusal available managed docker-install-attempted
rollback_case stopped refusal available stopped-managed docker-install-attempted
rollback_case labels-lost refusal available unlabelled-managed docker-install-attempted
rollback_case unavailable refusal unavailable empty docker-install-attempted
rollback_case inventory-failed refusal available unavailable docker-install-attempted
rollback_case ambiguous-old-snapshot refusal unavailable empty absent absent
rollback_case early-clean-install success unavailable empty pre-docker absent
rollback_case early-starting-daemon refusal activating empty pre-docker absent
rollback_case early-existing-data refusal unavailable empty pre-docker absent present
rollback_case early-existing-socket refusal unavailable empty pre-docker absent empty present
rollback_case healthy-prepared success available empty docker-install-attempted
rollback_case stopped-compose-infrastructure success available compose docker-install-attempted
rollback_case post-stop-race refusal available raced-managed docker-install-attempted
rollback_case foreign-running refusal available foreign-running docker-install-attempted
rollback_case compose-stop-failed refusal available compose docker-install-attempted present empty absent failure

echo 'PASS Ubuntu rollback refuses managed/restartable/unknown runtime, retains isolation on failure, pins local Docker, and supports empty fresh-install rollback.'

# Exercise the exact custom-data-root checker with real temporary filesystem
# fixtures, rather than relying solely on Docker/systemd decision shims.
source "$ROLLBACK_FUNCTIONS"
mkdir "$temporary/custom-data-root" "$temporary/empty-default-root"
python3 - "$temporary/daemon.json" "$temporary/custom-data-root" <<'PYROOT'
import json,pathlib,sys
pathlib.Path(sys.argv[1]).write_text(json.dumps({'data-root':sys.argv[2]}))
PYROOT
rollback_data_paths_empty "$temporary/daemon.json" "$temporary/empty-default-root"
printf 'existing state\n' > "$temporary/custom-data-root/metadata"
if rollback_data_paths_empty "$temporary/daemon.json" "$temporary/empty-default-root"; then
  echo 'Rollback accepted existing Docker state in a custom data root.' >&2; exit 1
fi
ln -s "$temporary/empty-default-root" "$temporary/linked-root"
python3 - "$temporary/daemon.json" "$temporary/linked-root" <<'PYROOT'
import json,pathlib,sys
pathlib.Path(sys.argv[1]).write_text(json.dumps({'data-root':sys.argv[2]}))
PYROOT
if rollback_data_paths_empty "$temporary/daemon.json" "$temporary/empty-default-root"; then
  echo 'Rollback accepted a symlinked Docker data root.' >&2; exit 1
fi
printf '{invalid json\n' > "$temporary/daemon.json"
if rollback_data_paths_empty "$temporary/daemon.json" "$temporary/empty-default-root"; then
  echo 'Rollback accepted unreadable daemon metadata.' >&2; exit 1
fi
echo 'PASS early rollback validates actual empty/custom/symlinked/corrupt Docker-state fixtures.'

# Exercise persisted one-way start markers for both install+start and a separate
# --start invocation, using only private temporary paths and a UID-only stat shim.
(
  source "$ROLLBACK_FUNCTIONS"
  die() { printf '%s\n' "$*" >&2; exit 1; }
  stat() { builtin command stat "$@" | sed "s/^$EUID:/0:/"; }
  ROOT=$temporary/start-stage-root
  snapshot_dir=$ROOT/backups/system/ubuntu-fixture
  mkdir -p "$ROOT/backups/system"
  chmod 700 "$ROOT/backups/system"
  mkdir -m 700 "$snapshot_dir"
  (umask 077; printf 'docker-install-attempted\n' > "$snapshot_dir/installer-stage")
  record_platform_start_attempted
  [[ $(cat "$ROOT/backups/system/platform-start-attempted") == platform-start-attempted ]]
  [[ $(cat "$snapshot_dir/installer-stage") == platform-start-attempted ]]
  [[ $(builtin command stat -c '%a' "$ROOT/backups/system/platform-start-attempted") == 600 ]]
  ROOT=$temporary/separate-start-stage-root
  snapshot_dir=
  mkdir -p "$ROOT/backups/system"
  chmod 700 "$ROOT/backups/system"
  record_platform_start_attempted
  [[ $(cat "$ROOT/backups/system/platform-start-attempted") == platform-start-attempted ]]
)
echo 'PASS any platform startup attempt persistently disables automatic host-configuration rollback before Docker or service mutation.'

# Startup must wait for the real durable-helper command. Record that command
# before harmless Docker/systemd stubs, then inject failure and require no start.
(
  source "$ROLLBACK_FUNCTIONS"
  die() { printf '%s\n' "$*" >&2; exit 1; }
  stat() { builtin command stat "$@" | sed "s/^$EUID:/0:/"; }
  ROOT=$temporary/durable-start-order
  snapshot_dir=
  with_tunnel=false
  mkdir -p "$ROOT/backups/system"
  chmod 700 "$ROOT/backups/system"
  trace=$temporary/durable-start-order.trace
  : > "$trace"
  check_prepared() { :; }
  python3() {
    printf 'durable-helper\n' >> "$trace"
    builtin command python3 "$@"
  }
  docker() {
    [[ $(cat "$ROOT/backups/system/platform-start-attempted") == platform-start-attempted ]]
    printf 'docker %s\n' "$*" >> "$trace"
  }
  systemctl() { printf 'systemctl %s\n' "$*" >> "$trace"; }
  start_stack
  [[ $(sed -n '1p' "$trace") == durable-helper ]]
  [[ $(sed -n '2p' "$trace") == 'docker compose up -d --build --wait --wait-timeout 180' ]]
  [[ $(sed -n '3p' "$trace") == 'systemctl enable --now zawertun-host.service zawertun-backup.timer zawertun-health.timer' ]]
  # Reconfirming an existing marker still executes the fsync helper.
  record_platform_start_attempted
  [[ $(tail -n1 "$trace") == durable-helper ]]
  : > "$trace"
  if (
    python3() { printf 'durable-helper-failed\n' >> "$trace"; return 1; }
    start_stack
  ) 2> "$temporary/durable-start-error"; then
    echo 'Startup continued after a failed durability barrier.' >&2; exit 1
  fi
  [[ $(cat "$trace") == durable-helper-failed ]]
  grep -Fq 'no application startup was attempted' "$temporary/durable-start-error"
)
echo 'PASS durable stage helper precedes every platform startup and fails closed before Docker/systemd start.'

(
  source "$ROLLBACK_FUNCTIONS"
  die() { printf '%s\n' "$*" >&2; exit 1; }
  stat() { builtin command stat "$@" | sed "s/^$EUID:/0:/"; }
  snapshot_dir=
  for unsafe in symlink hardlink permissions; do
    ROOT=$temporary/durable-stage-$unsafe
    mkdir -p "$ROOT/backups/system"
    chmod 700 "$ROOT/backups/system"
    target=$ROOT/original
    (umask 077; printf 'platform-start-attempted\n' > "$target")
    marker=$ROOT/backups/system/platform-start-attempted
    case "$unsafe" in
      symlink) ln -s "$target" "$marker";;
      hardlink) ln "$target" "$marker";;
      permissions) cp "$target" "$marker"; chmod 644 "$marker";;
    esac
    if (record_platform_start_attempted) > "$ROOT/out" 2> "$ROOT/error"; then
      echo "Durable start gate accepted unsafe marker: $unsafe" >&2; exit 1
    fi
    [[ $(cat "$target") == platform-start-attempted ]]
    grep -Fq 'startup refused' "$ROOT/error"
  done
)
echo 'PASS durable stage marker rejects symlinks, hardlinks and unsafe file modes.'
