#!/usr/bin/env bash
# Short, local-only soak for the experimental static reader; no live data.
set -euo pipefail

repo=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
script="$repo/tests/bench_storage_baseline.py"
binary="$repo/rust/target/release/zawertun-static-service"
if [[ ${1:-} == --inner ]]; then
  [[ $# == 2 && -d $2 ]] || { echo 'Internal scope invocation requires output directory.' >&2; exit 2; }
  python3 "$script" --verify-target-limits --synchronize-first-wave --requests 20000 --concurrency 16 16 16 \
    --server-command env ZAWERTUN_EXPERIMENTAL_STATIC=1 ZAWERTUN_STATIC_ALLOW_UNMOUNTED=1 "$binary" '{base}/projects' '{socket}' > "$2/rust-soak.json"
  printf 'Results saved to %s/rust-soak.json\n' "$2"
  exit
fi
[[ $# -eq 0 ]] || { echo 'Usage: tests/soak_static_scope.sh' >&2; exit 2; }
[[ -x $binary ]] || { echo 'First build: cargo build --release --locked --manifest-path rust/Cargo.toml -p zawertun-static-service' >&2; exit 1; }
for executable in systemd-run taskset python3; do command -v "$executable" >/dev/null || { echo "Missing $executable" >&2; exit 1; }; done
cpus=$(python3 - <<'PY'
import os
cpus=sorted(os.sched_getaffinity(0))
if len(cpus)<4:
 raise SystemExit('At least four allowed logical CPUs are required')
print(','.join(str(cpu) for cpu in cpus[:4]))
PY
)
output=$(mktemp -d -t zh-static-soak-scope-XXXXXXXX)
chmod 700 "$output"
printf 'Using CPUs %s; results in %s\n' "$cpus" "$output"
exec systemd-run --user --scope --quiet -p MemoryMax=13G -p MemorySwapMax=0 -p CPUQuota=400% -- \
  taskset --cpu-list "$cpus" bash "$0" --inner "$output"
