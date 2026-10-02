#!/bin/bash
set -euo pipefail
cd /opt/zawertun-host
install -d -m 700 backups/system
install -d data/projects data/images
if [ ! -f .env ]; then python3 scripts/init-env.py; fi
install -m 644 scripts/zawertun-storage.service /etc/systemd/system/zawertun-storage.service
systemctl daemon-reload
systemctl enable --now zawertun-storage
# Docker must wait for bounded project mounts on later boots. No Docker restart here.
install -d /etc/systemd/system/docker.service.d
if [ -f /etc/systemd/system/docker.service.d/zawertun.conf ]; then cp -a /etc/systemd/system/docker.service.d/zawertun.conf backups/system/docker-zawertun.conf.previous; fi
printf '[Unit]\nRequires=zawertun-storage.service\nAfter=zawertun-storage.service\n' > /etc/systemd/system/docker.service.d/zawertun.conf
systemctl daemon-reload
