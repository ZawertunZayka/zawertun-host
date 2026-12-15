#!/usr/bin/env bash
# Synthetic loopback workload only. One transient unit for client and server.
set -euo pipefail
cd "$(dirname "$0")/../apps/backend"
exec systemd-run --user --pipe --wait --collect --working-directory="$PWD" \
  -p CPUQuota=400% -p AllowedCPUs=0-3 -p MemoryMax=1G -p MemorySwapMax=0 \
  -p RuntimeMaxSec=300 /bin/bash -ec '
   for pass in 1 2 3; do
     "$1" --import tsx test/gateway-wave.mjs tcp
     "$1" --import tsx test/gateway-wave.mjs tcp 32 reuse
     for pool in 32 64 96; do
       "$1" --import tsx test/gateway-wave.mjs unix "$pool" reuse
     done
     "$1" --import tsx test/gateway-wave.mjs unix 64 fresh
   done
  ' bash "$(command -v node)"
