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

# Submit one filter-table transaction per family. Never flush a live chain
# between commands. --noflush preserves unrelated chains and rules.
install_family() {
  local tool=$1
  local -a rules=('*filter')
  local deny='INPUT -i zh+ -m comment --comment zawertun-project-host-deny -j DROP'
  local replies='INPUT -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT'
  local hook='DOCKER-USER -j ZAWERTUN-ISOLATION'
  local rule rc hooks
  local -a words
  if [[ $action == install ]]; then
    # Declaring only our own chain makes restore replace only its contents.
    rules+=(':ZAWERTUN-ISOLATION - [0:0]')
  fi
  for rule in "$deny" "$replies"; do
    read -r -a words <<< "$rule"
    if "$tool" -w -C "${words[@]}" 2>/dev/null; then
      rules+=("-D $rule")
    else
      rc=$?
      [[ $rc == 1 ]] || return "$rc"
    fi
  done
  # Return traffic for host-initiated loopback proxy connections goes first.
  rules+=("-I INPUT 1 ${deny#INPUT }" "-I INPUT 1 ${replies#INPUT }")
  if [[ $action == install ]]; then
    # -C cannot check a jump to a chain which does not exist on first boot.
    hooks=$("$tool" -w -S DOCKER-USER)
    while IFS= read -r rule; do
      if [[ $rule == "-A $hook" ]]; then rules+=("-D $hook"); fi
    done <<< "$hooks"
    rules+=(
      '-A ZAWERTUN-ISOLATION -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT'
      '-A ZAWERTUN-ISOLATION -o zh+ -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT'
      '-A ZAWERTUN-ISOLATION -i zh+ ! -o zh+ -j DROP'
      '-A ZAWERTUN-ISOLATION -j RETURN'
      "-I DOCKER-USER 1 ${hook#DOCKER-USER }"
    )
  fi
  printf '%s\n' "${rules[@]}" COMMIT | "${tool}-restore" -w --noflush
}

for tool in iptables-restore ip6tables-restore; do command -v "$tool" >/dev/null; done
for tool in iptables ip6tables; do install_family "$tool"; done
