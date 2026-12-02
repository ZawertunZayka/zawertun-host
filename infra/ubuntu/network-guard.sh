#!/bin/bash
set -euo pipefail

# Keep the host isolation policy inside Docker's supported DOCKER-USER hook.
# Never flush or edit UFW, Docker-managed chains, or unrelated nftables tables.
action=${1:-install}
for tool in iptables ip6tables; do command -v "$tool" >/dev/null 2>&1 || exit 1; done

remove_family() {
  local tool=$1
  if "$tool" -w -S DOCKER-USER >/dev/null 2>&1; then
    while "$tool" -w -C DOCKER-USER -j ZAWERTUN-ISOLATION 2>/dev/null; do
      "$tool" -w -D DOCKER-USER -j ZAWERTUN-ISOLATION
    done
  fi
  while "$tool" -w -C INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j DROP 2>/dev/null; do
    "$tool" -w -D INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j DROP
  done
  while "$tool" -w -C INPUT -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT 2>/dev/null; do
    "$tool" -w -D INPUT -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT
  done
  if "$tool" -w -S ZAWERTUN-ISOLATION >/dev/null 2>&1; then
    "$tool" -w -F ZAWERTUN-ISOLATION
    "$tool" -w -X ZAWERTUN-ISOLATION
  fi
}

remove_all() {
  remove_family iptables
  remove_family ip6tables
}

if [[ $action == remove ]]; then remove_all; exit 0; fi
[[ $action == install || $action == install-pre-docker ]] || {
  echo 'Usage: network-guard.sh [install-pre-docker|install|remove]' >&2; exit 2;
}

install_host_guard() {
  local tool=$1
  "$tool" -w -C INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j DROP 2>/dev/null ||
    "$tool" -w -I INPUT 1 -i zh+ -m comment --comment zawertun-project-host-deny -j DROP
  # docker-proxy reaches loopback-published ports through a zh+ bridge. Allow
  # replies to those host-initiated flows before the blanket container-to-host
  # deny; new container-originated connections remain blocked.
  while "$tool" -w -C INPUT -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT 2>/dev/null; do
    "$tool" -w -D INPUT -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT
  done
  "$tool" -w -I INPUT 1 -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT
}

for tool in iptables ip6tables; do install_host_guard "$tool"; done
[[ $action == install-pre-docker ]] && exit 0

install_family() {
  local tool=$1
  "$tool" -w -N ZAWERTUN-ISOLATION 2>/dev/null || true
  "$tool" -w -F ZAWERTUN-ISOLATION
  "$tool" -w -C DOCKER-USER -j ZAWERTUN-ISOLATION 2>/dev/null ||
    "$tool" -w -I DOCKER-USER 1 -j ZAWERTUN-ISOLATION
  "$tool" -w -A ZAWERTUN-ISOLATION -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  "$tool" -w -A ZAWERTUN-ISOLATION -o zh+ -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
  "$tool" -w -A ZAWERTUN-ISOLATION -i zh+ ! -o zh+ -j DROP
  # Inbound proxy traffic is intentionally not dropped here: Caddy is attached
  # to each project network. Any published tenant port must remain loopback-only.
  "$tool" -w -A ZAWERTUN-ISOLATION -j RETURN
}

for tool in iptables ip6tables; do install_family "$tool"; done
