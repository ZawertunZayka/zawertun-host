#!/bin/bash
set -euo pipefail
umask 077

root=/opt/zawertun-host
source_root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
action=install
with_tunnel=false
address_pool=${ZAWERTUN_DOCKER_ADDRESS_POOL:-172.30.0.0/16}

die() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
  printf '%s\n' 'Usage: scripts/install-rhel9.sh [--prepare-only | --start | --check] [--with-tunnel]'
}
while (($#)); do
  case "$1" in
    --prepare-only|--start|--check)
      [[ $action == install ]] || die 'Select one installation action.'
      action=${1#--}
      ;;
    --with-tunnel) with_tunnel=true ;;
    --help|-h) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
  shift
done

# shellcheck source=/dev/null
. /etc/os-release
os_version=${VERSION_ID:-}
[[ ${os_version%%.*} == 9 ]] || die 'This installer requires AlmaLinux 9 or Rocky Linux 9.'
case "${ID:-}" in
  almalinux) distro=alma ;;
  rocky) distro=rocky ;;
  *) die 'This installer requires AlmaLinux 9 or Rocky Linux 9.' ;;
esac
[[ -d /run/systemd/system ]] || die 'Run on a booted systemd host.'
[[ $(getenforce) == Enforcing ]] || die 'SELinux must be Enforcing.'
[[ -r /sys/fs/cgroup/cgroup.controllers ]] || die 'cgroups v2 are required.'
for controller in cpu memory pids; do
  grep -qw "$controller" /sys/fs/cgroup/cgroup.controllers || die "Missing cgroup controller: $controller"
done

check_docker() {
  local engine compose security
  engine=$(docker version --format '{{.Server.Version}}')
  [[ ${engine%%.*} =~ ^[0-9]+$ && ${engine%%.*} -ge 28 ]] || die 'Docker Engine 28 or newer is required for loopback port isolation.'
  compose=$(docker compose version --short)
  [[ $compose == 2.* || $compose == v2.* ]] || die 'Docker Compose V2 is required.'
  [[ $(docker info --format '{{.CgroupVersion}} {{.CgroupDriver}}') == '2 systemd' ]] || die 'Docker must use cgroups v2 and the systemd driver.'
  security=$(docker info --format '{{json .SecurityOptions}}')
  [[ $security == *name=selinux* ]] || die 'The Docker daemon is running without SELinux.'
}

check_compose() {
  docker compose config --format json | python3 -c '
import ipaddress
import json
import sys

services = json.load(sys.stdin)["services"]
for name, label in (("backend", "zawertun_backend_t"), ("runtime", "zawertun_runtime_t")):
    if f"label=type:{label}" not in services[name]["security_opt"]:
        sys.exit(f"The RHEL 9 SELinux {name} override is missing from Docker Compose.")
for name, service in services.items():
    if service.get("network_mode") == "host":
        sys.exit(f"{name} must not use the host network")
    for port in service.get("ports", []):
        if not ipaddress.ip_address(port.get("host_ip", "0.0.0.0")).is_loopback:
            sys.exit(f"{name} must bind published ports to loopback")
'
}

check_prepared() {
  check_docker
  check_compose
  local unit path
  for unit in firewalld.service zawertun-network-guard.service zawertun-storage.service; do
    systemctl is-active --quiet "$unit" || die "Inactive service: $unit"
  done
  nft list table inet zawertun_guard >/dev/null
  mountpoint -q data/mariadb || die 'MariaDB loop image is not mounted.'
  [[ -S /run/zawertun-storage/storage.sock ]] || die 'Storage socket is missing.'
  for path in /run/zawertun-storage /run/zawertun-storage/storage.sock; do
    [[ $(stat -c '%C' "$path") == *:zawertun_storage_run_t:* ]] ||
      die 'The storage socket SELinux context is incorrect. Review the installed policy and restorecon.'
  done
  [[ $(docker network inspect zawertun-sftp --format '{{index .Options "com.docker.network.bridge.name"}} {{index .Options "com.docker.network.bridge.enable_icc"}} {{.Internal}}') == 'zh-sftp false false' ]] ||
    die 'The dedicated SFTP bridge is missing or misconfigured.'
}

[[ $source_root == "$root" ]] || die "Install the reviewed source tree under $root first."
cd "$root"
if [[ $action == check ]]; then
  check_prepared
  if systemctl is-active --quiet zawertun-host.service; then
    /usr/local/libexec/zawertun-health
  fi
  exit
fi
[[ $EUID -eq 0 ]] || die 'Run the installer as root.'

snapshot_dir=
temporary_dir=
cleanup() {
  [[ -z $temporary_dir ]] || rm -rf -- "$temporary_dir"
}
trap cleanup EXIT

install_preserving_previous() {
  local source=$1 target=$2 mode=${3:-644}
  if [[ -f $target && ! -L $target ]] && cmp -s -- "$source" "$target"; then return; fi
  if [[ -e $target || -L $target ]]; then
    local backup="$snapshot_dir/${target#/}"
    mkdir -p -- "$(dirname -- "$backup")"
    cp -a -- "$target" "$backup"
  fi
  install -D -m "$mode" -- "$source" "$target"
}

configure_docker() {
  local source=/etc/docker/daemon.json candidate="$temporary_dir/daemon.json"
  python3 - "$source" "$candidate" "$address_pool" <<'PY'
import ipaddress
import json
from pathlib import Path
import subprocess
import sys

source, candidate = map(Path, sys.argv[1:3])
pool = ipaddress.ip_network(sys.argv[3], strict=True)
private_ranges = [ipaddress.ip_network(value) for value in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]
if pool.version != 4 or pool.prefixlen != 16 or not any(pool.subnet_of(network) for network in private_ranges):
    sys.exit("ZAWERTUN_DOCKER_ADDRESS_POOL must be an RFC1918 IPv4 /16 network.")
config = json.loads(source.read_text()) if source.exists() else {}
if not isinstance(config, dict):
    sys.exit("Docker daemon.json must contain an object.")
if "hosts" in config:
    sys.exit("Review hosts in Docker daemon.json before installation. Use the local systemd socket.")
if config.get("firewall-backend", "iptables") != "iptables":
    sys.exit("Use Docker's iptables backend with firewalld for this deployment.")
for key in ("iptables", "ip6tables"):
    if config.get(key, True) is not True:
        sys.exit(f"Review {key} in Docker daemon.json before installation.")
if config.get("allow-direct-routing", False):
    sys.exit("Disable Docker direct routing before installing this loopback origin.")
options = config.get("exec-opts", [])
if not isinstance(options, list) or not all(isinstance(item, str) for item in options):
    sys.exit("Review exec-opts in Docker daemon.json before installation.")
config["exec-opts"] = [option for option in options if not option.startswith("native.cgroupdriver=")]
config["exec-opts"].append("native.cgroupdriver=systemd")
config["selinux-enabled"] = True
sftp_pool = next(pool.subnets(new_prefix=24))
# Keep the SFTP /24 outside automatic allocations, including docker0.
pools = [{"base": str(network), "size": 28} for network in pool.address_exclude(sftp_pool)]
if "default-address-pools" in config and config["default-address-pools"] != pools:
    sys.exit("Existing Docker address pools differ. Review them before this clean-host installation.")
# Docker bridges from an earlier prepared installation use this pool already.
# Reject overlaps with every other host/LAN/VPN route, including connected routes.
docker_bridges = set()
listed = subprocess.run(["docker", "network", "ls", "--format", "{{.ID}}"],
                        capture_output=True, text=True, timeout=15)
if listed.returncode == 0 and listed.stdout.strip():
    networks = json.loads(subprocess.check_output(
        ["docker", "network", "inspect", *listed.stdout.split()], timeout=15))
    for network in networks:
        if network.get("Driver") == "bridge":
            interface = (network.get("Options") or {}).get("com.docker.network.bridge.name")
            docker_bridges.add(interface or ("docker0" if network["Name"] == "bridge" else "br-" + network["Id"][:12]))
routes = json.loads(subprocess.check_output(["ip", "-j", "-4", "route", "show", "table", "all"]))
for route in routes:
    destination = route.get("dst", "default")
    if destination == "default" or route.get("dev") in docker_bridges:
        continue
    if pool.overlaps(ipaddress.ip_network(destination, strict=False)):
        sys.exit(f"Docker pool overlaps host route {destination}. Select a reviewed private /16 pool.")
config["default-address-pools"] = pools
candidate.write_text(json.dumps(config, indent=2, sort_keys=True) + "\n")
PY
  dockerd --validate --config-file "$candidate" >/dev/null
  if systemctl is-active --quiet docker.service; then
    check_docker
    [[ -f $source ]] && cmp -s "$source" "$candidate" ||
      die 'Docker is active and daemon.json differs. Review in scheduled maintenance before rerunning.'
  fi
  install_preserving_previous "$candidate" "$source" 600
}

prepare() {
  local conflicting docker_fingerprint
  for conflicting in podman podman-docker runc; do
    if rpm -q "$conflicting" >/dev/null; then
      die "Conflicting package $conflicting is installed. Use a clean host or review dependencies in maintenance."
    fi
  done
  if [[ -e compose.override.yaml || -L compose.override.yaml ]]; then
    [[ -L compose.override.yaml && $(readlink compose.override.yaml) == infra/rhel9/compose.override.yaml ]] ||
      die 'Existing compose.override.yaml requires operator review before installation.'
  fi
  # The storage image must be created before Docker or Compose can mount its directory.
  install -d -m 700 backups/system data data/projects data/images data/net2ftp-secrets data/platform-secrets
  snapshot_dir=$(mktemp -d "$root/backups/system/rhel9-XXXXXXXX")
  temporary_dir=$(mktemp -d)
  dnf -y install dnf-plugins-core firewalld nftables container-selinux selinux-policy-devel \
    policycoreutils-python-utils openssh-clients e2fsprogs util-linux iproute make python3 gnupg2 tar gzip curl dnf-automatic chrony python3-dnf-plugin-versionlock
  curl --connect-timeout 15 --max-time 300 --retry 3 --retry-delay 2 -fsSL "https://download.docker.com/linux/$distro/gpg" -o "$temporary_dir/docker.gpg"
  docker_fingerprint=$(gpg --homedir "$temporary_dir" --batch --show-keys --with-colons "$temporary_dir/docker.gpg" | awk -F: '$1=="fpr" && !seen++ {print $10}')
  [[ $docker_fingerprint == 060A61C51B558A7F742B77AAC52FEB6B621E9F35 ]] || die 'Unexpected Docker repository key.'
  rpm --import "$temporary_dir/docker.gpg"
  dnf config-manager --add-repo "https://download.docker.com/linux/$distro/docker-ce.repo"
  # Alma/Rocky repositories currently publish the newer major plugin. Keep the
  # explicitly requested V2 release from Docker's signed EL9 package archive.
  local architecture compose_digest compose_rpm="$temporary_dir/docker-compose-plugin.rpm"
  architecture=$(uname -m)
  case "$architecture" in
    x86_64) compose_digest=89ef863c4580524a7ba70c7716806db4adf7dc1063faaf2ac56e4d332d9335f7 ;;
    aarch64) compose_digest=ed78e8149a749830fff85bf3ee0460368d7eb20181f661bd71d86f985c3e1c1d ;;
    *) die 'The reviewed Compose V2 package is available for x86_64 and aarch64.' ;;
  esac
  curl --connect-timeout 15 --max-time 300 --retry 3 --retry-delay 2 -fsSL "https://download.docker.com/linux/centos/9/$architecture/stable/Packages/docker-compose-plugin-2.40.3-1.el9.$architecture.rpm" -o "$compose_rpm"
  printf '%s  %s\n' "$compose_digest" "$compose_rpm" | sha256sum --check
  rpmkeys --checksig --verbose "$compose_rpm" > "$temporary_dir/compose-signature"
  grep -Fq 'key ID 621e9f35: OK' "$temporary_dir/compose-signature" || die 'The Compose package lacks the expected Docker signature.'
  dnf -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin "$compose_rpm"
  if [[ -f /etc/dnf/plugins/versionlock.list ]]; then
    install -D -m 600 /etc/dnf/plugins/versionlock.list "$snapshot_dir/etc/dnf/plugins/versionlock.list"
  fi
  dnf versionlock add docker-compose-plugin

  if "$with_tunnel"; then
    dnf config-manager --add-repo https://pkg.cloudflare.com/cloudflared.repo
    dnf -y install cloudflared
    install_preserving_previous infra/cloudflared/zawertun-cloudflared.service /etc/systemd/system/zawertun-cloudflared.service
    install_preserving_previous infra/systemd/zawertun-cloudflared.service.d/override.conf /etc/systemd/system/zawertun-cloudflared.service.d/override.conf
    install_preserving_previous infra/rhel9/cloudflared.conf /etc/systemd/system/zawertun-cloudflared.service.d/rhel9.conf
  fi

  configure_docker
  cp -- infra/rhel9/zawertun.{te,fc} "$temporary_dir/"
  make -C "$temporary_dir" -f /usr/share/selinux/devel/Makefile zawertun.pp
  semodule -i "$temporary_dir/zawertun.pp"
  restorecon -RF infra/caddy data/net2ftp-secrets data/platform-secrets
  restorecon -F infra/phpmyadmin.php
  [[ -L compose.override.yaml ]] || ln -s infra/rhel9/compose.override.yaml compose.override.yaml
  if [[ ! -e .env ]]; then python3 scripts/init-env.py; fi
  [[ -f .env && ! -L .env && $(stat -c '%u:%a' .env) == 0:600 ]] ||
    die 'The platform environment must be a root-owned regular file with mode 0600.'
  python3 scripts/configure-storage-policy.py --env "$root/.env" --output "$temporary_dir/storage-policy.env"
  install_preserving_previous "$temporary_dir/storage-policy.env" /etc/zawertun-storage-policy.env 600
  check_compose

  install_preserving_previous scripts/zawertun-storage.service /etc/systemd/system/zawertun-storage.service
  install_preserving_previous infra/rhel9/storage.conf /etc/systemd/system/zawertun-storage.service.d/rhel9.conf
  install_preserving_previous infra/rhel9/docker.conf /etc/systemd/system/docker.service.d/zawertun.conf
  install_preserving_previous infra/rhel9/zawertun-network-guard.service /etc/systemd/system/zawertun-network-guard.service
  for unit in zawertun-host.service zawertun-backup.service zawertun-backup.timer; do
    install_preserving_previous "infra/systemd/$unit" "/etc/systemd/system/$unit"
  done
  install_preserving_previous infra/rhel9/host.conf /etc/systemd/system/zawertun-host.service.d/rhel9.conf
  install_preserving_previous infra/rhel9/check-health.sh /usr/local/libexec/zawertun-health 755
  for unit in zawertun-health.service zawertun-health.timer; do
    install_preserving_previous "infra/rhel9/$unit" "/etc/systemd/system/$unit"
  done
  systemctl daemon-reload
  systemctl enable --now firewalld.service chronyd.service zawertun-storage.service
  systemctl start zawertun-network-guard.service
  systemctl enable --now docker.service
  check_docker
  if ! docker network inspect zawertun-sftp >/dev/null 2>&1; then
    sftp_subnet=$(python3 -c 'import ipaddress,sys; print(next(ipaddress.ip_network(sys.argv[1]).subnets(new_prefix=24)))' "$address_pool")
    # Docker deliberately does not publish host ports for an internal bridge.
    # Native SFTP therefore uses a normal dedicated bridge, while the nftables
    # guard denies new container-to-host and container-to-external traffic.
    docker network create --driver bridge --subnet "$sftp_subnet" \
      --opt com.docker.network.bridge.name=zh-sftp \
      --opt com.docker.network.bridge.enable_icc=false zawertun-sftp >/dev/null
  fi
  check_prepared
  bash scripts/build-runtime-images.sh
  printf 'Previous configuration saved under %s\n' "$snapshot_dir"
}

start_stack() {
  check_prepared
  docker compose up -d --build --wait --wait-timeout 180
  systemctl enable --now zawertun-host.service
  systemctl enable --now zawertun-backup.timer zawertun-health.timer dnf-automatic-notifyonly.timer
  if [[ -f /etc/systemd/system/zawertun-cloudflared.service && -f .env.cloudflared ]]; then
    [[ $(stat -c '%u:%a' .env.cloudflared) == 0:600 ]] || die 'The Cloudflare token file must be root-owned with mode 0600.'
    systemctl enable --now zawertun-cloudflared.service
  fi
}

case $action in
  install) prepare; start_stack ;;
  prepare-only) prepare; printf '%s\n' 'Target prepared. Compose stack and Tunnel were not started.' ;;
  start) start_stack ;;
esac
