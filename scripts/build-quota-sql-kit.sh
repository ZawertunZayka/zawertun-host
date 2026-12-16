#!/usr/bin/env bash
# Build from a trusted checkout after npm ci in apps/backend. No .env is packaged.
set -euo pipefail
umask 077
[[ $# == 1 ]] || { echo "Usage: $0 NEW_PRIVATE_DIRECTORY" >&2; exit 2; }
mkdir -m 700 -- "$1"
out=$(realpath -- "$1")
cd "$(dirname "$(realpath "$0")")/.."
mkdir -m 700 "$out/scripts" "$out/tests"
cp scripts/{quota_*.py,account_quota*.py,assess_account_quota.py,configure-storage-policy.py,migrate_shared_account.py,shared_account_storage.py,storage_policy.py,storage.py} "$out/scripts/"
cp tests/quota_pg_trial.py "$out/tests/"
cd apps/backend
./node_modules/.bin/esbuild src/quotaMaintenance.ts --platform=node --format=esm --target=node22 --bundle --outfile="$out/client.mjs"
chmod 0644 "$out/client.mjs"
node --import tsx --input-type=module -e "import {quotaSchema} from './test/quotaFixture.ts';process.stdout.write(quotaSchema)" > "$out/schema.sql"
cd "$out"
sha256sum client.mjs schema.sql scripts/*.py tests/*.py > SHA256SUMS
sha256sum SHA256SUMS
