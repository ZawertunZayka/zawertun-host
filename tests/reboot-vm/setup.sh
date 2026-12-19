#!/bin/bash
# cloud-init first boot script. This is not a host installer.
set -euo pipefail
[[ $(cat /sys/class/dmi/id/product_serial) == ZH-DISPOSABLE-REBOOT &&
    $(systemd-detect-virt) == kvm && ! -e /opt/zawertun-host && ! -e /var/lib/docker ]]
exec >/dev/ttyS0 2>&1
trap 'echo "ZH_SETUP_FAILED line=$LINENO"; systemctl poweroff --no-block' ERR
mkdir /mnt/seed
mount -o ro,nosuid,nodev,noexec /dev/sr0 /mnt/seed
cd /mnt/seed
install -d /opt/zawertun-host/{data,scripts} /etc/systemd/system/docker.service.d /usr/local/libexec
install -m 0644 storage.py storage_policy.py shared_account_storage.py init-env.py configure-storage-policy.py /opt/zawertun-host/scripts/
install -m 0644 zawertun-*.service /etc/systemd/system/
install -m 0644 zawertun.conf /etc/systemd/system/docker.service.d/
install -m 0755 network-guard.sh /usr/local/libexec/zawertun-network-guard
install -m 0600 pools /root/pools
install -m 0700 check.py /root/check.py
if [[ -f services.py ]]; then
  install -m 0600 services.py /root/
  install -d /opt/zh-lab
  install -m 0644 pool.conf php.ini /opt/zh-lab/
fi
install -m 0644 env-template /opt/zawertun-host/.env.example
python3 /opt/zawertun-host/scripts/init-env.py --school
python3 /opt/zawertun-host/scripts/configure-storage-policy.py
cat >/etc/systemd/system/zh-boot-check.service <<'UNIT'
[Unit]
After=cloud-final.service docker.service
Wants=docker.service
[Service]
Type=oneshot
StandardOutput=tty
StandardError=tty
TTYPath=/dev/ttyS1
ExecStart=/usr/bin/python3 -u /root/check.py
TimeoutStartSec=480
[Install]
WantedBy=cloud-init.target
UNIT
systemctl daemon-reload
dpkg -i ./*.deb
systemctl enable docker.service zh-boot-check.service
systemctl start --no-block zh-boot-check.service
