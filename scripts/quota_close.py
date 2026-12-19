#!/usr/bin/env python3
"""Root-only offline quota closure. No SQL, credentials or service changes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess

from account_quota_journal import BatchJournal, PENDING, TEMPORARY, identity
from quota_config_plan import _POLICY
from quota_config_snapshot import _read
from quota_cutover_plan import MAX_BYTES, load
from quota_finalize import check_release_direction, close_batch
from quota_inputs import save_evidence

BASE = Path('/opt/zawertun-host/data')


def journal_state(base, batch, direction, saved):
    """Report only the journal outcome, never current SQL or service readiness."""
    identity(batch)
    if direction not in ('apply', 'rollback'):
        raise ValueError('Invalid direction')
    doc = load(saved, BatchJournal.LIMIT)
    if not isinstance(doc, dict) or not isinstance(doc.get('records'), list) or not doc['records']:
        raise ValueError('Missing batch records')
    first = doc['records'][0]
    if not isinstance(first, dict):
        raise ValueError('Invalid journal row')
    store = BatchJournal(base, batch, first.get('owner'))
    expected = 'published' if direction == 'apply' else 'rolled_back'
    if any(row['phase'] != expected for row in store._check(doc)['records']):
        raise ValueError('Wrong journal phase')
    prefix = '.quota-closed-' + batch + '-'
    archive = prefix + direction
    fd = _POLICY.protected_parent(base / PENDING)
    try:
        def detect():
            names = set(os.listdir(fd))
            check_release_direction(names, batch, direction)
            if TEMPORARY in names:
                raise ValueError('Conflicting journal')
            if (PENDING in names) == (archive in names):
                raise ValueError('Ambiguous journal outcome')
            return PENDING if PENDING in names else archive

        name = detect()
        if _read(fd, name, BatchJournal.LIMIT) != saved or detect() != name:
            raise ValueError('Unexpected journal bytes')
        return 'pending' if name == PENDING else 'archived'
    finally:
        os.close(fd)


def run(action, batch, direction, evidence, snapshot_sha256=None, *, required_bindings=None):
    if os.geteuid() != 0:
        raise PermissionError('Root required')
    identity(batch)
    if action not in ('status', 'capture', 'check', 'commit', 'verify-boot', 'verify-broker') or direction not in ('apply', 'rollback'):
        raise ValueError('Invalid operation')
    parent = _POLICY.protected_parent(evidence / 'root-inventory.json')
    try:
        if stat.S_IMODE(os.fstat(parent).st_mode) != 0o700:
            raise ValueError('Private evidence directory required')
        filename = 'journal-' + direction + '.json'
        if action == 'capture':
            live = _POLICY.protected_parent(BASE / PENDING)
            try:
                saved = _read(live, PENDING, BatchJournal.LIMIT)
            finally:
                os.close(live)
        else:
            saved = _read(parent, filename, BatchJournal.LIMIT)
        current = journal_state(BASE, batch, direction, saved)
        if action == 'status' or (current == 'archived' and action not in ('verify-boot', 'verify-broker')):
            return current
        root = _read(parent, 'root-inventory.json', MAX_BYTES)
        db = _read(parent, 'db-summary.json', MAX_BYTES)
        if action in ('verify-boot', 'verify-broker'):
            if current != 'archived':
                raise ValueError('Unfinished closure')
            from quota_boot import verify_boot
            verify_boot(BASE, batch, direction, evidence, snapshot_sha256, saved, root, db,
                        live=action == 'verify-broker', required_bindings=required_bindings)
            if journal_state(BASE, batch, direction, saved) != 'archived':
                raise ValueError('Journal changed during mount check')
            return 'broker_verified' if action == 'verify-broker' else 'mounts_verified'
        proof = _read(parent, 'sql-' + direction + '.sha256', 65).decode('ascii').removesuffix('\n')
        if action == 'capture':
            def persist(raw):
                if raw != saved or journal_state(BASE, batch, direction, raw) != 'pending':
                    raise ValueError('Pending journal changed before capture')
                save_evidence(parent, filename, '.' + filename + '.next', raw, BatchJournal.LIMIT)

            return close_batch(BASE, batch, evidence, snapshot_sha256, root, db, direction=direction,
                               sql_check=proof, journal_sha256=hashlib.sha256(saved).hexdigest(),
                               capture=persist)
    finally:
        os.close(parent)
    close_batch(BASE, batch, evidence, snapshot_sha256, root, db, direction=direction,
                sql_check=proof, journal_sha256=hashlib.sha256(saved).hexdigest(),
                dry_run=action == 'check')
    expected = 'pending' if action == 'check' else 'archived'
    if journal_state(BASE, batch, direction, saved) != expected:
        raise ValueError('Unexpected journal outcome')
    return 'checked_fenced' if action == 'check' else 'archived'


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=('status', 'capture', 'check', 'commit', 'verify-boot', 'verify-broker'))
    parser.add_argument('batch')
    parser.add_argument('direction', choices=('apply', 'rollback'))
    parser.add_argument('evidence', type=Path)
    parser.add_argument('--snapshot-sha256')
    args = parser.parse_args()
    if args.action != 'status' and not args.snapshot_sha256:
        parser.error('A reviewed snapshot digest is required')
    try:
        state = run(**vars(args))
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Quota closure refused. Keep services stopped and inspect private evidence.\n')
    print(json.dumps({'journal': state, 'direction': args.direction, 'services_started': False}))


if __name__ == '__main__':
    main()
