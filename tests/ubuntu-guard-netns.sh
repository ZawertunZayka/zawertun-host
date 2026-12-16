#!/bin/bash
# Execute the actual nft-backed rules only in a fresh network namespace.
set -euo pipefail
[[ $# == 0 ]]
flags=(--net)
if (( EUID != 0 )); then flags+=(--user --map-root-user); fi
guard="$(dirname "$(realpath "$0")")/../infra/ubuntu/network-guard.sh"
exec unshare "${flags[@]}" -- bash -s -- "$(readlink /proc/self/ns/net)" "$guard" <<'ISOLATED'
set -euo pipefail
[[ -n "$1" && "$1" != "$(readlink /proc/self/ns/net)" ]]
guard=$2
# A fresh network namespace has only the loopback interface.
[[ $(ip -o link show | wc -l) == 1 ]]
ip link show dev lo >/dev/null
for tool in iptables ip6tables; do
  [[ $("$tool" --version) == *nf_tables* ]]
  "$tool" -A INPUT -i lo -j ACCEPT
done
"$guard" install-pre-docker
for tool in iptables ip6tables; do
  "$tool" -C INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j DROP
  "$tool" -N DOCKER-USER
  "$tool" -A DOCKER-USER -j RETURN
done
"$guard" install
for tool in iptables ip6tables; do
  before=$("$tool" -S)
  "$guard" install
  [[ $before == "$("$tool" -S)" ]]
  "$tool" -C INPUT -i lo -j ACCEPT
  "$tool" -C DOCKER-USER -j RETURN
  "$tool" -C ZAWERTUN-ISOLATION -i zh+ ! -o zh+ -j DROP
  [[ $("$tool" -S DOCKER-USER 1) == '-A DOCKER-USER -j ZAWERTUN-ISOLATION' ]]
  [[ $("$tool" -S INPUT 1) == *zawertun-project-host-established* ]]
  [[ $("$tool" -S INPUT 2) == *zawertun-project-host-deny* ]]
  # An invalid replacement must preserve the previous complete table.
  if printf '%s\n' '*filter' ':ZAWERTUN-ISOLATION - [0:0]' '-A ZAWERTUN-ISOLATION -j MISSING' COMMIT |
     "${tool}-restore" -w --noflush 2>/dev/null; then exit 1; fi
  [[ $before == "$("$tool" -S)" ]]
done
"$guard" remove
for tool in iptables ip6tables; do
  "$tool" -C INPUT -i lo -j ACCEPT
  "$tool" -C DOCKER-USER -j RETURN
  [[ $("$tool" -S) != *ZAWERTUN-ISOLATION* ]]
  [[ $("$tool" -S) != *zawertun-project-host* ]]
done
echo 'PASS isolated IPv4/IPv6 rules, reload, failed transaction and explicit removal'
ISOLATED
