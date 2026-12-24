#!/bin/bash
set -euo pipefail
cd "$(dirname "$(realpath "$0")")/.."
wordpress=$(python3 scripts/prepare-wordpress.py --build-flag)
docker build --build-arg "WORDPRESS_ENABLED=$wordpress" --tag zawertun/php:local docker/php
for runtime in static sftp net2ftp-sftp net2ftp net2ftp-gateway; do
  docker build --tag "zawertun/$runtime:local" "docker/$runtime"
done
