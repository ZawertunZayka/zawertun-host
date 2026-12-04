#!/bin/bash
set -euo pipefail
umask 077

root=/opt/zawertun-host
[[ $EUID -eq 0 ]] || { echo "Run the installer as root" >&2; exit 1; }
[[ "$(realpath "$(dirname "$0")/..")" == "$root" ]] || {
  echo "Install the reviewed source tree under $root first" >&2
  exit 1
}
cd "$root"
for tool in docker systemctl python3 mkfs.ext4 mount iptables flock; do
  command -v "$tool" >/dev/null || { echo "Missing command: $tool" >&2; exit 1; }
done
docker compose version >/dev/null

install -d -m 700 backups/system data data/projects data/images data/net2ftp-secrets data/platform-secrets
if [[ ! -e .env ]]; then python3 scripts/init-env.py; fi
docker compose config --quiet

backup_units=$(mktemp -d backups/system/units-before-install-XXXXXXXX)
install_unit() {
  local source=$1
  local target="/etc/systemd/system/${source##*/}"
  if [[ -e "$target" ]]; then cp -a -- "$target" "$backup_units/"; fi
  install -m 644 "$source" "$target"
}
install_unit scripts/zawertun-storage.service
for unit in zawertun-host.service zawertun-backup.service zawertun-backup.timer; do
  install_unit "infra/systemd/$unit"
done
install -d /etc/systemd/system/docker.service.d
dropin=/etc/systemd/system/docker.service.d/zawertun.conf
if [[ -f "$dropin" ]]; then cp -a -- "$dropin" "$backup_units/"; fi
printf '[Unit]\nRequires=zawertun-storage.service\nAfter=zawertun-storage.service\n' > "$dropin"
systemctl daemon-reload
systemctl enable --now zawertun-storage.service
systemctl enable --now docker.service
scripts/build-runtime-images.sh
docker compose up -d --build --wait --wait-timeout 180
systemctl enable zawertun-host.service
systemctl start zawertun-host.service
systemctl enable --now zawertun-backup.timer
