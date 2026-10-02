#!/bin/sh
set -eu
cd /opt/zawertun-host
docker compose exec backend npm run create-admin
