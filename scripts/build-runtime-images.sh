#!/bin/bash
set -euo pipefail
cd "$(dirname "$(realpath "$0")")/.."
for runtime in php static sftp net2ftp-sftp net2ftp net2ftp-gateway; do
  docker build --tag "zawertun/$runtime:local" "docker/$runtime"
done
