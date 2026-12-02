#!/bin/bash
set -euo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
installer=$root/scripts/install-ubuntu.sh
guard=$root/infra/ubuntu/network-guard.sh
compose_override=$root/infra/ubuntu/compose.override.yaml
storage_unit=$root/infra/ubuntu/zawertun-storage.service
host_guard_unit=$root/infra/ubuntu/zawertun-host-guard.service
host_unit=$root/infra/ubuntu/zawertun-host.service
backup_unit=$root/infra/systemd/zawertun-backup.service
temporary=$(mktemp -d)
trap 'python3 -c "import shutil,sys;shutil.rmtree(sys.argv[1],ignore_errors=True)" "$temporary"' EXIT

for file in "$installer" "$guard" "$0"; do bash -n "$file"; done
"$installer" --help >/dev/null
grep -Fq 'COMPOSE_PROFILES=tunnel,telegram docker compose config --format json' "$installer"
grep -Fq -- '--resolve localhost:8443:127.0.0.1 --insecure https://localhost:8443/api/health' "$installer"
! grep -Fq 'ExecStartPre=' "$storage_unit"
grep -Fq 'CapabilityBoundingSet=CAP_NET_ADMIN' "$host_guard_unit"
grep -Fq 'AmbientCapabilities=CAP_NET_ADMIN' "$host_guard_unit"
grep -Fq 'ExecStart=/usr/bin/docker compose up -d --wait --wait-timeout 180' "$host_unit"
grep -Fq 'After=docker.service zawertun-host.service' "$backup_unit"
grep -Fq 'apparmor=docker-default' "$compose_override"
! grep -Fq 'no-new-privileges:true' "$compose_override"
python3 - "$installer" <<'PY'
from pathlib import Path
import sys
text=Path(sys.argv[1]).read_text()
prepare=text.split('prepare() {',1)[1].split('\n}\n\nstart_stack()',1)[0]
assert prepare.index('install -d -m 700 backups/system') < prepare.index('mktemp -d "$ROOT/backups/system/ubuntu-XXXXXXXX"')
PY
grep -Fq '"tunnel", "--metrics", "0.0.0.0:20241"' "$root/docker-compose.yml"
grep -Fq '"127.0.0.1:20241:20241"' "$root/docker-compose.yml"
grep -Fq 'POSTGRES_HOST_AUTH_METHOD: scram-sha-256' "$root/docker-compose.yml"
grep -Fq 'mariadb --protocol=socket -uroot' "$root/docker-compose.yml"
grep -Fq 'information_schema.ENGINES' "$root/docker-compose.yml"
[[ $(grep -Fc 'mariadb_socket:/run/mysqld' "$root/docker-compose.yml") == 2 ]]
! grep -Fq 'MARIADB_ROOT_HOST' "$root/docker-compose.yml"
grep -Fq "socketPath:'/run/mysqld/mysqld.sock'" "$root/apps/backend/src/db.ts"
grep -Fq 'docker compose --profile '\''*'\'' up -d --wait --wait-timeout 180' "$root/scripts/backup.sh"
grep -Fq 'docker kill --signal=USR1 zh-caddy' "$root/scripts/backup.sh"
if grep -Eq '"(0\.0\.0\.0|\[::\]):20241:20241"' "$root/docker-compose.yml"; then
  echo 'Cloudflare metrics must not be published on a public interface.' >&2
  exit 1
fi

for release in noble resolute; do
  version=24.04; [[ $release == resolute ]] && version=26.04
  cat > "$temporary/os-release" <<EOF
ID=ubuntu
NAME="Ubuntu"
VERSION_ID="$version"
VERSION_CODENAME=$release
UBUNTU_CODENAME=$release
EOF
  output=$("$installer" --plan --os-release "$temporary/os-release")
  [[ $output == *"Ubuntu Server $version ($release)"* ]]
  [[ $output == *'Compose V2.40.3'* ]]
done

cat > "$temporary/os-release" <<'EOF'
ID=ubuntu
VERSION_ID="22.04"
VERSION_CODENAME=jammy
EOF
if "$installer" --plan --os-release "$temporary/os-release" >"$temporary/out" 2>"$temporary/error"; then
  echo 'Unsupported Ubuntu release passed --plan.' >&2
  exit 1
fi
grep -Fq 'Supported releases are Ubuntu Server 24.04 LTS and 26.04 LTS.' "$temporary/error"

# Exercise the exact firewall commands with harmless PATH shims; no host iptables
# or network state is changed by this test.
mkdir "$temporary/bin"
for tool in iptables ip6tables; do
  cat > "$temporary/bin/$tool" <<'SHIM'
#!/bin/bash
printf '%s\n' "${0##*/} $*" >> "$ZAWERTUN_FIREWALL_TRACE"
for arg in "$@"; do [[ $arg == -C ]] && exit 1; done
exit 0
SHIM
  chmod 755 "$temporary/bin/$tool"
done
export PATH="$temporary/bin:$PATH"
export ZAWERTUN_FIREWALL_TRACE="$temporary/firewall.log"
"$guard" install-pre-docker
grep -Fq 'iptables -w -I INPUT 1 -i zh+ -m comment --comment zawertun-project-host-deny -j DROP' "$ZAWERTUN_FIREWALL_TRACE"
grep -Fq 'iptables -w -I INPUT 1 -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT' "$ZAWERTUN_FIREWALL_TRACE"
if grep -Fq 'DOCKER-USER' "$ZAWERTUN_FIREWALL_TRACE"; then
  echo 'Pre-Docker guard must not depend on chains Docker has not created.' >&2
  exit 1
fi
: > "$ZAWERTUN_FIREWALL_TRACE"
"$guard" install
grep -Fq 'iptables -w -A ZAWERTUN-ISOLATION -i zh+ ! -o zh+ -j DROP' "$ZAWERTUN_FIREWALL_TRACE"
while IFS= read -r rule; do
  if [[ $rule == *ZAWERTUN-ISOLATION* && $rule == *'-o zh+'* && $rule == *'-j DROP'* && $rule != *'! -o zh+'* ]]; then
    echo 'Guard must not drop forwarded traffic to project networks; Caddy uses this path.' >&2
    exit 1
  fi
done < "$ZAWERTUN_FIREWALL_TRACE"
for protocol in iptables ip6tables; do
  grep -Fq "$protocol -w -I INPUT 1 -i zh+" "$ZAWERTUN_FIREWALL_TRACE"
  drop_line=$(grep -nF "$protocol -w -I INPUT 1 -i zh+ -m comment --comment zawertun-project-host-deny -j DROP" "$ZAWERTUN_FIREWALL_TRACE" | cut -d: -f1)
  established_line=$(grep -nF "$protocol -w -I INPUT 1 -i zh+ -m conntrack --ctstate ESTABLISHED,RELATED -m comment --comment zawertun-project-host-established -j ACCEPT" "$ZAWERTUN_FIREWALL_TRACE" | cut -d: -f1)
  if (( established_line <= drop_line )); then
    echo "Established host replies must be inserted after the container-to-host deny for $protocol." >&2
    exit 1
  fi
  grep -Fq "$protocol -w -I DOCKER-USER 1 -j ZAWERTUN-ISOLATION" "$ZAWERTUN_FIREWALL_TRACE"
done
echo 'PASS Ubuntu clean-host installer plan, release gates, and firewall ordering without host mutation.'
