#!/usr/bin/env python3
"""Query OSV for the exact crates.io versions in Cargo.lock; never build code."""
import argparse
import datetime
import hashlib
import json
import re
from pathlib import Path
import sys
import tomllib
import urllib.error
import urllib.request


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--lock', type=Path, default=Path(__file__).resolve().parents[1] / 'rust/Cargo.lock')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--resolved-tree', type=Path, help='cargo tree output with --prefix none --format {p}')
    parser.add_argument('--active-only', action='store_true', help='fail only for affected packages in the supplied resolved tree; still report all locked findings')
    args = parser.parse_args()
    if args.active_only and not args.resolved_tree:
        parser.error('--active-only requires --resolved-tree')
    raw = args.lock.read_bytes()
    packages = [p for p in tomllib.loads(raw.decode())['package'] if p.get('source', '').startswith('registry+')]
    if any(p['source'] != 'registry+https://github.com/rust-lang/crates.io-index' for p in packages):
        print('Unsupported registry; private package metadata was not sent to OSV', file=sys.stderr)
        return 2
    queries = [{'package': {'ecosystem': 'crates.io', 'name': p['name']}, 'version': p['version']} for p in packages]
    request = urllib.request.Request('https://api.osv.dev/v1/querybatch',
        data=json.dumps({'queries': queries}).encode(), headers={'Content-Type': 'application/json'}, method='POST')
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            data = json.load(response)
        results = data['results']
        if len(results) != len(packages) or any(not isinstance(result, dict) for result in results):
            raise ValueError('incomplete OSV response')
        if any('error' in result or not isinstance(result.get('vulns', []), list)
               or any(not isinstance(v, dict) or not isinstance(v.get('id'), str) for v in result.get('vulns', []))
               for result in results):
            raise ValueError('invalid OSV result')
    except (OSError, ValueError, KeyError, urllib.error.URLError) as error:
        print(f'OSV check unavailable: {type(error).__name__}', file=sys.stderr)
        return 2
    findings = [{'name': p['name'], 'version': p['version'], 'advisories': sorted(v['id'] for v in r['vulns'])}
                for p, r in zip(packages, results) if r.get('vulns')]
    report = {'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'source': 'https://api.osv.dev/v1/querybatch', 'cargo_lock_sha256': hashlib.sha256(raw).hexdigest(),
              'packages_queried': len(packages), 'findings': findings,
              'scope': 'Registry dependencies in Cargo.lock; advisory database snapshot, not a code or image audit.'}
    active_findings = findings
    if args.resolved_tree:
        active = set()
        for line in args.resolved_tree.read_text().splitlines():
            match = re.match(r'([^ ]+) v([^ ]+)', line)
            if match:
                active.add((match[1], match[2]))
        if not active:
            print('Resolved dependency tree is empty or invalid', file=sys.stderr)
            return 2
        for finding in findings:
            finding['present_in_resolved_tree'] = (finding['name'], finding['version']) in active
        active_findings = [f for f in findings if f['present_in_resolved_tree']]
        report['resolved_tree'] = args.resolved_tree.name
        report['active_affected_versions'] = len(active_findings)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_name(args.output.name + '.tmp')
    temporary.write_text(json.dumps(report, indent=2) + '\n')
    temporary.replace(args.output)
    print(f"Queried {len(packages)} locked crates; affected locked versions: {len(findings)}; affected resolved versions: {len(active_findings)}")
    return 1 if (active_findings if args.active_only else findings) else 0


if __name__ == '__main__':
    raise SystemExit(main())
