#!/bin/bash
set -euo pipefail
umask 077

# Clean-host installer for Ubuntu Server 24.04/26.04 LTS only.
# It deliberately refuses to adopt existing Docker state; migrate that state
# with the reviewed snapshot/restore workflow before attempting installation.
readonly ROOT=/opt/zawertun-host
readonly DOCKER_KEY_FINGERPRINT=9DC858229FC7DD38854AE2D88D81803C0EBFCD88
readonly COMPOSE_VERSION=2.40.3
readonly COMPOSE_AMD64=dba9d98e1ba5bfe11d88c99b9bd32fc4a0624a30fafe68eea34d61a3e42fd372
readonly COMPOSE_ARM64=d26373b19e89160546d15407516cc59f453030d9bc5b43ba7faf16f7b4980137
source_root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
action=install
with_tunnel=false
plan_os_release=

die() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  cat <<'USAGE'
Usage: scripts/install-ubuntu.sh [--prepare-only | --start | --check | --plan]
       scripts/install-ubuntu.sh --rollback /opt/zawertun-host/backups/system/ubuntu-<id>
Options:
  --prepare-only  Prepare the clean Ubuntu host; do not start the Compose stack.
  --start         Start the already prepared platform.
  --check         Verify host, storage, firewall, Compose and service health.
  --plan          Print the plan without modifying the host (test/support only).
  --os-release    Supply a fixture OS-release file; allowed only with --plan.
  --with-tunnel   Enable the Compose Cloudflare Tunnel profile on install/start.
  --rollback DIR  Restore configuration from a prior installer snapshot. Data and
                  Docker packages are preserved.
USAGE
}

rollback_dir=
while (($#)); do
  case "$1" in
    --prepare-only|--start|--check|--plan)
      [[ $action == install ]] || die 'Select one installation action.'
      action=${1#--};;
    --with-tunnel) with_tunnel=true;;
    --os-release)
      (($# >= 2)) || die '--os-release requires a path.'
      plan_os_release=$2; shift;;
    --rollback)
      (($# >= 2)) || die '--rollback requires a snapshot directory.'
      [[ $action == install ]] || die 'Rollback cannot be combined with another action.'
      action=rollback; rollback_dir=$2; shift;;
    --help|-h) usage; exit 0;;
    *) usage >&2; exit 2;;
  esac
  shift
done
[[ -z $plan_os_release || $action == plan ]] || die '--os-release may only be used with --plan.'
DOCKER_POOL=
SFTP_SUBNET=

read_os_release() {
  local file=$1 line key value
  [[ -f $file && -r $file ]] || die "Cannot read OS release metadata: $file"
  OS_ID= OS_VERSION= OS_CODENAME=
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line == *=* ]] || continue
    key=${line%%=*}; value=${line#*=}
    value=${value%$'\r'}
    if [[ ${value:0:1} == '"' && ${value: -1} == '"' ]] ||
       [[ ${value:0:1} == "'" && ${value: -1} == "'" ]]; then
      value=${value:1:${#value}-2}
    fi
    case "$key" in
      ID) OS_ID=$value;;
      VERSION_ID) OS_VERSION=$value;;
      VERSION_CODENAME|UBUNTU_CODENAME) [[ -n $OS_CODENAME ]] || OS_CODENAME=$value;;
    esac
  done < "$file"
}

check_supported_os() {
  local file=${1:-/etc/os-release}
  read_os_release "$file"
  [[ $OS_ID == ubuntu ]] || die 'This installer supports Ubuntu Server only.'
  case "$OS_VERSION" in
    24.04) [[ $OS_CODENAME == noble ]] || die 'Ubuntu 24.04 must use the noble codename.';;
    26.04) [[ $OS_CODENAME == resolute ]] || die 'Ubuntu 26.04 must use the resolute codename.';;
    *) die 'Supported releases are Ubuntu Server 24.04 LTS and 26.04 LTS.';;
  esac
  case "$(dpkg --print-architecture 2>/dev/null || true)" in
    amd64|arm64) :;;
    *) [[ $action == plan ]] || die 'Docker Compose V2 pin is available only on amd64 and arm64.';;
  esac
}

if [[ $action == plan ]]; then
  check_supported_os "${plan_os_release:-/etc/os-release}"
  printf 'Ubuntu Server %s (%s): apt + signed Docker repository, Docker Engine, Compose V%s, cgroups v2/systemd, AppArmor default profile, iptables DOCKER-USER isolation, loop-backed ext4 storage.\n' \
    "$OS_VERSION" "$OS_CODENAME" "$COMPOSE_VERSION"
  printf '%s\n' 'No host files, packages, services, firewall rules, secrets or Docker data are changed by --plan.'
  exit 0
fi

check_supported_os
[[ -d /run/systemd/system ]] || die 'Run on a booted systemd host.'
[[ -r /sys/fs/cgroup/cgroup.controllers ]] || die 'cgroups v2 are required.'
for controller in cpu memory pids; do
  grep -qw "$controller" /sys/fs/cgroup/cgroup.controllers || die "Missing cgroup controller: $controller"
done

if [[ $action != check && $action != rollback ]]; then
  [[ $EUID -eq 0 ]] || die 'Run the installer as root.'
  [[ $source_root == "$ROOT" ]] || die "Install the reviewed source tree under $ROOT first."
  cd "$ROOT"
fi

check_no_legacy_docker_state() {
  local package
  for package in docker.io docker-compose docker-compose-v2 docker-doc docker-buildx podman-docker containerd runc \
    docker-ce docker-ce-cli docker-compose-plugin docker-buildx-plugin containerd.io; do
    if dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null | grep -qx installed; then
      die "Conflicting package $package exists; migrate/backup it explicitly before installing Zawertun Host."
    fi
  done
  if systemctl is-active --quiet docker.service; then
    local containers
    containers=$(docker ps -aq 2>/dev/null || true)
    [[ -z $containers ]] || die 'Docker has existing containers. The installer will not start, replace or adopt them.'
    die 'Docker is already active. Stop it and perform the documented migration/maintenance checks before installation.'
  fi
  # Never auto-start a daemon that could restore unrelated or user-owned containers.
  if [[ -d /var/lib/docker ]] && find /var/lib/docker -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
    die 'Existing /var/lib/docker state detected. Back up and migrate it explicitly; this clean-host installer will not touch it.'
  fi
  for unit in zawertun-storage.service zawertun-host-guard.service zawertun-network-guard.service zawertun-host.service \
    zawertun-backup.service zawertun-backup.timer zawertun-health.service zawertun-health.timer \
    zawertun-cloudflared.service; do
    if [[ -e /etc/systemd/system/$unit || -L /etc/systemd/system/$unit ]]; then
      die "Existing systemd unit $unit detected; review current installation before proceeding."
    fi
  done
  for path in data/projects data/images data/mariadb; do
    if [[ -d $ROOT/$path ]] && find "$ROOT/$path" -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
      die "Existing project storage at $ROOT/$path detected. Use the reviewed migration backup/restore workflow; this installer will not touch it."
    fi
  done
  if [[ -e /etc/docker/daemon.json ]]; then
    [[ -f /etc/docker/daemon.json && ! -L /etc/docker/daemon.json ]] ||
      die 'Existing Docker daemon.json is not a regular file; operator review is required.'
    python3 -m json.tool /etc/docker/daemon.json >/dev/null || die 'Existing daemon.json is invalid.'
    local docker_root
    docker_root=$(python3 -c 'import json,pathlib;print(json.loads(pathlib.Path("/etc/docker/daemon.json").read_text()).get("data-root","/var/lib/docker"))')
    if [[ -d $docker_root ]] && find "$docker_root" -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
      die "Existing Docker data root detected at $docker_root; back up and migrate it explicitly first."
    fi
  fi
  if systemctl is-enabled --quiet nftables.service 2>/dev/null &&
     [[ -s /etc/nftables.conf ]] && ! grep -Eq '^\s*(#|$)' /etc/nftables.conf; then
    die 'A native nftables ruleset is enabled. Docker requires iptables-managed policy; review firewall migration first.'
  fi
}

check_docker() {
  local engine compose security
  engine=$(docker version --format '{{.Server.Version}}')
  [[ ${engine%%.*} =~ ^[0-9]+$ && ${engine%%.*} -ge 28 ]] || die 'Docker Engine 28 or newer is required for loopback port isolation.'
  compose=$(docker compose version --short)
  [[ $compose == "$COMPOSE_VERSION" || $compose == "v$COMPOSE_VERSION" ]] || die "Docker Compose V$COMPOSE_VERSION is required."
  [[ $(docker info --format '{{.CgroupVersion}} {{.CgroupDriver}}') == '2 systemd' ]] || die 'Docker must use cgroups v2 with the systemd driver.'
  security=$(docker info --format '{{json .SecurityOptions}}')
  [[ $security == *name=apparmor* ]] || die 'Docker is not using AppArmor. Install/enable Ubuntu AppArmor before continuing.'
  [[ $(iptables --version) == *nf_tables* && $(ip6tables --version) == *nf_tables* ]] ||
    die 'Ubuntu Docker networking requires iptables-nft and ip6tables-nft.'
}

check_compose() {
  COMPOSE_PROFILES=tunnel,telegram docker compose config --format json | python3 -c '
import ipaddress,json,sys
doc=json.load(sys.stdin)
services=doc["services"]
for name in ("runtime","backend"):
    service=services[name]
    options=service.get("security_opt",[])
    if "apparmor=docker-default" not in options:
        sys.exit(f"{name} must explicitly use the Docker AppArmor profile")
    if "no-new-privileges:true" not in options:
        sys.exit(f"{name} must retain no-new-privileges")
    if service.get("network_mode")=="host":
        sys.exit(f"{name} must not use the host network")
for name,service in services.items():
    if service.get("network_mode")=="host": sys.exit(f"{name} must not use host networking")
    for port in service.get("ports",[]):
        host=port.get("host_ip","0.0.0.0")
        if not ipaddress.ip_address(host).is_loopback:
            sys.exit(f"{name} publishes a port outside loopback: {host}")
cloud=services["cloudflared"]
if cloud.get("command",[])[0:3] != ["tunnel","--metrics","0.0.0.0:20241"]:
    sys.exit("Cloudflare metrics must listen on 0.0.0.0:20241 inside the tunnel container")
if not any(port.get("host_ip")=="127.0.0.1" and port.get("published")=="20241" and port.get("target")==20241
           for port in cloud.get("ports",[])):
    sys.exit("Cloudflare metrics must publish only on host loopback 127.0.0.1:20241")
'
}

check_prepared() {
  [[ -f .env && ! -L .env && $(stat -c '%u:%a' .env) == 0:600 ]] ||
    die 'The platform environment must be a root-owned regular file with mode 0600.'
  check_docker
  check_compose
  local unit
  for unit in zawertun-storage.service zawertun-host-guard.service docker.service zawertun-network-guard.service; do
    systemctl is-active --quiet "$unit" || die "Inactive service: $unit"
  done
  mountpoint -q data/mariadb || die 'MariaDB loop image is not mounted.'
  [[ -S /run/zawertun-storage/storage.sock ]] || die 'Storage socket is missing.'
  iptables -w -C INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j DROP
  iptables -w -C DOCKER-USER -j ZAWERTUN-ISOLATION
  iptables -w -C ZAWERTUN-ISOLATION -i zh+ ! -o zh+ -j DROP
  ip6tables -w -C INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j DROP
  ip6tables -w -C DOCKER-USER -j ZAWERTUN-ISOLATION
  [[ $(docker network inspect zawertun-sftp --format '{{index .Options "com.docker.network.bridge.name"}} {{index .Options "com.docker.network.bridge.enable_icc"}} {{.Internal}}') == 'zh-sftp false false' ]] ||
    die 'The dedicated SFTP bridge is missing or misconfigured.'
}

snapshot_dir=
temporary_dir=
cleanup() { [[ -z $temporary_dir ]] || rm -rf -- "$temporary_dir"; }
trap cleanup EXIT

record_path() {
  local target=$1 state
  if awk -F '\t' -v path="$target" '$2==path { found=1 } END { exit !found }' "$snapshot_dir/state.tsv" 2>/dev/null; then return; fi
  if [[ -e $target || -L $target ]]; then
    state=present
    mkdir -p -- "$snapshot_dir/files$(dirname -- "$target")"
    cp -a -- "$target" "$snapshot_dir/files$target"
  else state=absent; fi
  printf '%s\t%s\n' "$state" "$target" >> "$snapshot_dir/state.tsv"
}

install_preserving_previous() {
  local source=$1 target=$2 mode=${3:-644}
  [[ -f $source ]] || die "Missing reviewed source file: $source"
  if [[ -f $target && ! -L $target ]] && cmp -s -- "$source" "$target"; then return; fi
  record_path "$target"
  install -D -m "$mode" -- "$source" "$target"
}

choose_address_pool() {
  local configured=${ZAWERTUN_DOCKER_ADDRESS_POOL:-172.30.0.0/16}
  python3 - "$configured" <<'PYPOOL'
import ipaddress,json,subprocess,sys
pool=ipaddress.ip_network(sys.argv[1],strict=True)
private=[ipaddress.ip_network(v) for v in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')]
if pool.version!=4 or pool.prefixlen!=16 or not any(pool.subnet_of(v) for v in private):
    sys.exit('ZAWERTUN_DOCKER_ADDRESS_POOL must be an RFC1918 IPv4 /16')
bridges=set()
listed=subprocess.run(['docker','network','ls','--format','{{.ID}}'],capture_output=True,text=True)
if listed.returncode==0 and listed.stdout.strip():
    for row in json.loads(subprocess.check_output(['docker','network','inspect',*listed.stdout.split()],timeout=15)):
        if row.get('Driver')=='bridge':
            opt=row.get('Options') or {}
            bridges.add(opt.get('com.docker.network.bridge.name') or ('docker0' if row['Name']=='bridge' else 'br-'+row['Id'][:12]))
routes=json.loads(subprocess.check_output(['ip','-j','-4','route','show','table','all'],timeout=15))
for route in routes:
    destination=route.get('dst','default')
    if destination=='default' or route.get('dev') in bridges: continue
    if pool.overlaps(ipaddress.ip_network(destination,strict=False)):
        sys.exit(f'Docker address pool overlaps host route {destination}; set ZAWERTUN_DOCKER_ADDRESS_POOL.')
print(pool)
PYPOOL
}

configure_docker() {
  local target=/etc/docker/daemon.json candidate="$temporary_dir/daemon.json"
  DOCKER_POOL=$(choose_address_pool)
  SFTP_SUBNET=$(python3 -c 'import ipaddress,sys; print(next(ipaddress.ip_network(sys.argv[1]).subnets(new_prefix=24)))' "$DOCKER_POOL")
  python3 - "$target" "$candidate" "$DOCKER_POOL" <<'PYDOCKER'
import ipaddress,json,subprocess,sys
from pathlib import Path
source,candidate=map(Path,sys.argv[1:3]); pool=ipaddress.ip_network(sys.argv[3])
config=json.loads(source.read_text()) if source.exists() else {}
if not isinstance(config,dict): sys.exit('Docker daemon.json must contain an object')
if 'hosts' in config: sys.exit('Review Docker daemon hosts before installing; use the local system socket')
for key in ('iptables','ip6tables'):
    if config.get(key,True) is not True: sys.exit(f'Docker {key} must remain enabled for DOCKER-USER isolation')
if config.get('allow-direct-routing',False): sys.exit('Disable Docker direct routing before installation')
opts=config.get('exec-opts',[])
if not isinstance(opts,list) or not all(isinstance(item,str) for item in opts): sys.exit('Review Docker exec-opts')
config['exec-opts']=[item for item in opts if not item.startswith('native.cgroupdriver=')]+['native.cgroupdriver=systemd']
config['iptables']=True; config['ip6tables']=True
sftp=next(pool.subnets(new_prefix=24)); defaults=[{'base':str(net),'size':28} for net in pool.address_exclude(sftp)]
if 'default-address-pools' in config and config['default-address-pools']!=defaults:
    sys.exit('Existing Docker address pools differ; inspect them before installation')
config['default-address-pools']=defaults
candidate.write_text(json.dumps(config,indent=2,sort_keys=True)+'\n')
PYDOCKER
  dockerd --validate --config-file "$candidate" >/dev/null
  if [[ -f $target ]] && cmp -s "$target" "$candidate"; then return; fi
  record_path "$target"
  install -D -m 600 -- "$candidate" "$target"
}

install_compose_v2() {
  local arch asset digest url="$temporary_dir/docker-compose"
  case "$(dpkg --print-architecture)" in
    amd64) arch=x86_64; digest=$COMPOSE_AMD64;;
    arm64) arch=aarch64; digest=$COMPOSE_ARM64;;
    *) die 'Docker Compose V2 pin is verified only for amd64 and arm64.';;
  esac
  asset="docker-compose-linux-$arch"
  curl --connect-timeout 15 --max-time 300 --retry 3 --retry-delay 2 -fsSL \
    "https://github.com/docker/compose/releases/download/v$COMPOSE_VERSION/$asset" -o "$url"
  printf '%s  %s\n' "$digest" "$url" | sha256sum --check
  local target=/usr/local/lib/docker/cli-plugins/docker-compose
  record_path "$target"
  install -D -m 755 -- "$url" "$target"
}

prepare() {
  check_no_legacy_docker_state
  local arch codename temporary_key fingerprint sftp_subnet
  arch=$(dpkg --print-architecture)
  read_os_release /etc/os-release
  codename=$OS_CODENAME
  install -d -m 700 backups/system
  snapshot_dir=$(mktemp -d "$ROOT/backups/system/ubuntu-XXXXXXXX")
  chmod 700 "$snapshot_dir"
  : > "$snapshot_dir/state.tsv"; chmod 600 "$snapshot_dir/state.tsv"
  temporary_dir=$(mktemp -d)
  install -d -m 700 backups/system data data/projects data/images data/net2ftp-secrets data/platform-secrets
  install -d -m 755 /etc/apt/keyrings /etc/apt/sources.list.d \
    /etc/systemd/system/docker.service.d /usr/local/lib/docker/cli-plugins /usr/local/libexec

  # Add an early host INPUT guard before any Docker package can start dockerd.
  install_preserving_previous infra/ubuntu/network-guard.sh /usr/local/libexec/zawertun-network-guard 755
  install_preserving_previous infra/ubuntu/zawertun-host-guard.service /etc/systemd/system/zawertun-host-guard.service
  install_preserving_previous infra/ubuntu/zawertun-storage.service /etc/systemd/system/zawertun-storage.service
  install_preserving_previous infra/ubuntu/docker.service.d/zawertun.conf /etc/systemd/system/docker.service.d/zawertun.conf
  systemctl daemon-reload
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates curl gnupg e2fsprogs util-linux iproute2 iptables apparmor apparmor-utils \
    chrony unattended-upgrades
  # Apply the isolated host INPUT deny before Docker packages can start dockerd.
  systemctl enable --now zawertun-host-guard.service zawertun-storage.service
  temporary_key="$temporary_dir/docker.asc"
  curl --connect-timeout 15 --max-time 300 --retry 3 --retry-delay 2 -fsSL \
    https://download.docker.com/linux/ubuntu/gpg -o "$temporary_key"
  fingerprint=$(gpg --batch --show-keys --with-colons "$temporary_key" | awk -F: '$1=="fpr" && !seen++ {print $10}')
  [[ $fingerprint == "$DOCKER_KEY_FINGERPRINT" ]] || die 'Docker apt key fingerprint does not match the reviewed key.'
  record_path /etc/apt/keyrings/docker.asc
  install -m 644 -- "$temporary_key" /etc/apt/keyrings/docker.asc
  local source_file=/etc/apt/sources.list.d/docker.sources
  temporary_key="$temporary_dir/docker.sources"
  cat > "$temporary_key" <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $codename
Components: stable
Architectures: $arch
Signed-By: /etc/apt/keyrings/docker.asc
EOF
  if [[ ! -f $source_file ]] || ! cmp -s "$temporary_key" "$source_file"; then
    record_path "$source_file"
    install -m 644 "$temporary_key" "$source_file"
  fi
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    docker-ce docker-ce-cli containerd.io docker-buildx-plugin
  install_compose_v2

  # Preserve unrelated daemon settings, and reject unsafe firewall overrides.
  configure_docker
  if systemctl is-active --quiet docker.service; then
    systemctl restart docker.service
  else
    systemctl enable --now docker.service
  fi

  # Apply unattended security updates without unattended reboots.
  local upgrades_conf=/etc/apt/apt.conf.d/52zawertun-upgrades
  temporary_key="$temporary_dir/52zawertun-upgrades"
  cat > "$temporary_key" <<'APTUPGRADES'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Origins-Pattern {
  "origin=Ubuntu,codename=${distro_codename}-security";
  "origin=Docker,label=Docker CE,codename=${distro_codename},component=stable";
};
Unattended-Upgrade::Automatic-Reboot "false";
Unattended-Upgrade::Automatic-Reboot-WithUsers "false";
APTUPGRADES
  install_preserving_previous "$temporary_key" "$upgrades_conf" 644
  printf '%s\t%s\n' \
    "$(systemctl is-enabled apt-daily-upgrade.timer 2>/dev/null || printf disabled)" \
    "$(systemctl is-active apt-daily-upgrade.timer 2>/dev/null || printf inactive)" \
    > "$snapshot_dir/apt-daily-upgrade.state"
  systemctl enable --now apt-daily-upgrade.timer
  if [[ ! -e .env ]]; then python3 scripts/init-env.py; fi
  [[ -f .env && ! -L .env && $(stat -c '%u:%a' .env) == 0:600 ]] ||
    die 'The platform environment must be a root-owned regular file with mode 0600.'
  if "$with_tunnel" && ! grep -q '^CLOUDFLARE_TUNNEL_TOKEN=.' .env; then
    die '--with-tunnel requires a configured CLOUDFLARE_TUNNEL_TOKEN in .env.'
  fi
  [[ -L compose.override.yaml ]] &&
    [[ $(readlink compose.override.yaml) == infra/ubuntu/compose.override.yaml ]] || {
      if [[ -e compose.override.yaml || -L compose.override.yaml ]]; then
        die 'Existing compose.override.yaml needs operator review before installation.'
      fi
      ln -s infra/ubuntu/compose.override.yaml compose.override.yaml
      printf 'absent\t%s\n' "$ROOT/compose.override.yaml" >> "$snapshot_dir/state.tsv"
    }
  check_compose

  install_preserving_previous infra/ubuntu/zawertun-network-guard.service /etc/systemd/system/zawertun-network-guard.service
  install_preserving_previous infra/ubuntu/zawertun-host.service /etc/systemd/system/zawertun-host.service
  install_preserving_previous infra/systemd/zawertun-backup.service /etc/systemd/system/zawertun-backup.service
  install_preserving_previous infra/systemd/zawertun-backup.timer /etc/systemd/system/zawertun-backup.timer
  install_preserving_previous infra/ubuntu/zawertun-cloudflared.service /etc/systemd/system/zawertun-cloudflared.service
  install_preserving_previous infra/rhel9/check-health.sh /usr/local/libexec/zawertun-health 755
  install_preserving_previous infra/rhel9/zawertun-health.service /etc/systemd/system/zawertun-health.service
  install_preserving_previous infra/rhel9/zawertun-health.timer /etc/systemd/system/zawertun-health.timer
  systemctl daemon-reload
  systemctl enable --now apparmor.service chrony.service \
    zawertun-host-guard.service zawertun-network-guard.service
  check_docker
  # Ensure loopback-only origin ports and iptables firewall integration before
  # creating runtime networks or starting platform containers.
  # Reuse the exact pool selected against this host's routes in configure_docker.
  SFTP_SUBNET=$(python3 -c 'import ipaddress,sys; print(next(ipaddress.ip_network(sys.argv[1]).subnets(new_prefix=24)))' "$DOCKER_POOL")
  if ! docker network inspect zawertun-sftp >/dev/null 2>&1; then
    docker network create --driver bridge --subnet "$SFTP_SUBNET" \
      --opt com.docker.network.bridge.name=zh-sftp \
      --opt com.docker.network.bridge.enable_icc=false zawertun-sftp >/dev/null
  fi
  check_prepared
  bash scripts/build-runtime-images.sh
  printf 'Ubuntu host prepared. Snapshot: %s\n' "$snapshot_dir"
}

start_stack() {
  check_prepared
  docker compose up -d --build --wait --wait-timeout 180
  systemctl enable --now zawertun-host.service zawertun-backup.timer zawertun-health.timer
  if "$with_tunnel"; then
    grep -q '^CLOUDFLARE_TUNNEL_TOKEN=.' .env || die 'Cloudflare tunnel token is missing.'
    systemctl enable --now zawertun-cloudflared.service
  fi
}

rollback() {
  [[ $EUID -eq 0 ]] || die 'Run rollback as root.'
  [[ $source_root == "$ROOT" ]] || die "Install the reviewed source tree under $ROOT first."
  [[ $rollback_dir == "$ROOT"/backups/system/ubuntu-* && -d $rollback_dir && ! -L $rollback_dir ]] ||
    die 'Rollback directory must be a real Ubuntu installer snapshot under backups/system.'
  [[ $(stat -c '%u:%a' "$rollback_dir") == 0:700 && -f $rollback_dir/state.tsv ]] ||
    die 'Rollback snapshot ownership or permissions are unsafe.'
  cd "$ROOT"
  temporary_dir=$(mktemp -d)
  systemctl stop zawertun-cloudflared.service zawertun-host.service zawertun-backup.timer \
    zawertun-health.timer apt-daily-upgrade.timer 2>/dev/null || true
  systemctl stop zawertun-network-guard.service zawertun-host-guard.service 2>/dev/null || true
  # Remove our host and DOCKER-USER rules while the installed helper still exists.
  /usr/local/libexec/zawertun-network-guard remove 2>/dev/null || true
  # The storage broker has no unmount-on-stop operation: keep loop images mounted
  # and untouched so rollback cannot risk losing user/project filesystem data.
  systemctl stop zawertun-storage.service 2>/dev/null || true
  while IFS=$'\t' read -r state target; do
    [[ $target == /* && $target != *'/../'* && $target != *'/..' ]] || die 'Invalid path in installer snapshot.'
    case "$target" in
      /etc/apt/keyrings/docker.asc|/etc/apt/sources.list.d/docker.sources|/etc/apt/apt.conf.d/52zawertun-upgrades|/etc/docker/daemon.json|\
      /usr/local/lib/docker/cli-plugins/docker-compose|/usr/local/libexec/zawertun-network-guard|\
      /etc/systemd/system/zawertun-*|/etc/systemd/system/docker.service.d/zawertun.conf|\
      "$ROOT/compose.override.yaml") :;;
      *) die "Unapproved path in installer snapshot: $target";;
    esac
    if [[ $state == present ]]; then
      [[ -e $rollback_dir/files$target || -L $rollback_dir/files$target ]] || die "Missing original config backup: $target"
      install -d -m 755 "$(dirname -- "$target")"
      cp -a --remove-destination "$rollback_dir/files$target" "$target"
    elif [[ $state == absent ]]; then
      if [[ -e $target || -L $target ]]; then rm -f -- "$target"; fi
    else die 'Invalid state entry in installer snapshot.'; fi
  done < "$rollback_dir/state.tsv"
  if [[ -f $rollback_dir/apt-daily-upgrade.state ]]; then
    local old_enabled old_active
    IFS=$'\t' read -r old_enabled old_active < "$rollback_dir/apt-daily-upgrade.state"
    if [[ $old_enabled == enabled || $old_enabled == static ]]; then
      systemctl enable apt-daily-upgrade.timer
    else
      systemctl disable apt-daily-upgrade.timer 2>/dev/null || true
    fi
    if [[ $old_active == active ]]; then
      systemctl start apt-daily-upgrade.timer
    else
      systemctl stop apt-daily-upgrade.timer 2>/dev/null || true
    fi
  fi
  systemctl disable zawertun-cloudflared.service zawertun-host.service \
    zawertun-network-guard.service zawertun-backup.timer zawertun-health.timer \
    zawertun-host-guard.service zawertun-storage.service 2>/dev/null || true
  systemctl daemon-reload
  if systemctl is-active --quiet docker.service; then systemctl restart docker.service; fi
  printf 'Configuration rolled back from %s. Docker packages and platform data were preserved.\n' "$rollback_dir"
  printf 'Loop-backed storage mounts may remain mounted; inspect them before any manual unmount.\n'
}

case "$action" in
  check)
    cd "$ROOT"
    check_prepared
    if systemctl is-active --quiet zawertun-host.service; then
      curl --fail --silent --show-error --max-time 10 \
        --resolve localhost:8443:127.0.0.1 --insecure https://localhost:8443/api/health
    fi
    ;;
  prepare-only) prepare;;
  start) cd "$ROOT"; start_stack;;
  install) prepare; start_stack;;
  rollback) rollback;;
esac
