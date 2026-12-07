#!/usr/bin/env bash
# Disposable microbenchmark: no production connections, no Docker or project data.
set -euo pipefail

repo=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
script="$repo/tests/bench_storage_baseline.py"
binary="$repo/rust/target/release/zawertun-static-service"
if [[ ${1:-} == --inner ]]; then
  [[ $# == 2 && -d $2 ]] || { echo 'Internal scope invocation requires output directory.' >&2; exit 2; }
  output=$2
  python3 "$script" --verify-target-limits --synchronize-first-wave --concurrency 1 4 16 300 > "$output/python.json"
  python3 "$script" --verify-target-limits --synchronize-first-wave --concurrency 1 4 16 300 --server-command env ZAWERTUN_EXPERIMENTAL_STATIC=1 ZAWERTUN_STATIC_ALLOW_UNMOUNTED=1 "$binary" '{base}/projects' '{socket}' > "$output/rust.json"
  printf 'Results saved to %s\n' "$output"
  exit
fi
[[ $# -eq 0 ]] || { echo 'Usage: tests/bench_static_300_scope.sh' >&2; exit 2; }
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
output=$(mktemp -d -t zh-static-300-scope-XXXXXXXX)
chmod 700 "$output"
printf 'Using CPUs %s; results in %s\n' "$cpus" "$output"
# The scope includes client and server; it is destroyed by systemd on exit.
# --verify-target-limits makes the test fail if any requested restriction is absent.
exec systemd-run --user --scope --quiet -p MemoryMax=13G -p MemorySwapMax=0 -p CPUQuota=400% -- \
  taskset --cpu-list "$cpus" bash "$0" --inner "$output"
