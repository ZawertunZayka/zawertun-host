#!/bin/bash
set -euo pipefail

status=$(curl --silent --show-error --fail --max-time 8 \
  --resolve localhost:8443:127.0.0.1 --insecure https://localhost:8443/api/health)
python3 -c '
import json
import sys

status = json.load(sys.stdin)
for service in ("backend", "postgres", "mariadb", "docker", "storage"):
    if status.get(service) != "ok":
        sys.exit(f"Unhealthy or missing service: {service}")
' <<< "$status"
if systemctl is-enabled --quiet zawertun-cloudflared.service 2>/dev/null; then
  curl --silent --show-error --fail --max-time 5 http://127.0.0.1:20241/ready >/dev/null
fi
