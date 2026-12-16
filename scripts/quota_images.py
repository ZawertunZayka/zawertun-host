#!/usr/bin/env python3
"""Sequential, restartable offline publication of a reviewed account image batch."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess

from account_quota_journal import PENDING, TEMPORARY, identity
from account_quota_publication import Publication
import quota_config_activation as activation
from quota_config_plan import _POLICY
from quota_config_snapshot import _read, recover
from quota_cutover_plan import MAX_BYTES, load, validate_cutover
from quota_finalize import _check_boot_paths, check_sql, check_budget
from quota_inputs import _build

FORWARD = ('verified', 'publishing', 'published')
REVERSE = ('published', 'rolling_back', 'rolled_back')
ACTIONS = ('check-publish', 'publish', 'check-rollback', 'rollback',
           'recover-journal-publish', 'recover-journal-rollback')


def _verify_journal(batch, records, approved):
    # Reconstruct the original verified journal, retaining order and all hashes.
    doc = dict(format='account-quota-batch-v1', batch=batch,
               records=[dict(row, phase='verified') for row in records])
    raw = json.dumps(doc, separators=(',', ':'), sort_keys=True).encode('ascii')
    if hashlib.sha256(raw).hexdigest() != approved:
        raise ValueError('Reviewed batch changed')


def _preview_transition(store, reverse):
    """Only accept the exact next durable journal step of the sequential driver."""
    store._held()
    before = _read(store.fd, PENDING, store.LIMIT)
    staged = _read(store.fd, TEMPORARY, store.LIMIT)
    document = store._check(load(before, store.LIMIT))
    if before != json.dumps(document, separators=(',', ':'), sort_keys=True).encode('ascii'):
        raise ValueError('Noncanonical pending journal')
    phases = REVERSE if reverse else FORWARD
    rows = document['records']
    order = rows[::-1] if reverse else rows
    index = next((i for i, row in enumerate(order) if row['phase'] != phases[2]), len(rows))
    if (index == len(rows) or order[index]['phase'] not in phases[:2]
            or any(row['phase'] != phases[0] for row in order[index+1:])
            or any(row['aborted'] for row in rows)):
        raise ValueError('Invalid interrupted batch order')
    order[index]['phase'] = phases[phases.index(order[index]['phase']) + 1]
    store._check(document)
    if staged != json.dumps(document, separators=(',', ':'), sort_keys=True).encode('ascii'):
        raise ValueError('Incomplete or unrelated journal transition')
    return rows, (before, staged)


def _commit_transition(store, reverse, expected):
    # Re-read after checking the whole detached inventory and both policy files.
    store._held()
    activation._seal(store.fd, TEMPORARY)
    if _preview_transition(store, reverse)[1] != expected:
        raise ValueError('Journal changed during recovery')
    os.replace(TEMPORARY, PENDING, src_dir_fd=store.fd, dst_dir_fd=store.fd)
    os.fsync(store.fd)
    if _read(store.fd, PENDING, store.LIMIT) != expected[1]:
        raise ValueError('Journal replacement failed')
    return dict(journal_recovered=True, moved=0, fenced=True)


def _operations(pub, batch, approved, reverse, check_only):
    records = pub.journal.read_batch()
    _verify_journal(batch, records, approved)
    phases = REVERSE if reverse else FORWARD
    if any(row['phase'] not in phases or row['aborted'] for row in records):
        raise ValueError('Unexpected direction')
    remaining = [row for row in records if row['phase'] != phases[2]]
    if reverse:
        remaining.reverse()
    remaining.sort(key=lambda row: row['phase'] != phases[1])
    if not check_only:
        original = pub.journal.owner
        try:
            for row in remaining:
                pub.journal.owner = row['owner']
                if pub.journal.read() != row:
                    raise ValueError('Changed batch member')
                if reverse:
                    pub.rollback()
                else:
                    pub.publish()
        finally:
            pub.journal.owner = original
        final = pub.journal.read_batch()
        if final != [dict(row, phase=phases[2]) for row in records]:
            raise ValueError('Image operation incomplete')
    return dict(total=len(records), remaining=len(remaining) if check_only else 0,
                moved=0 if check_only else len(remaining), fenced=True, check_only=check_only)


def run(action, batch, evidence, snapshot_sha256, journal_sha256, inputs_sha256):
    identity(batch)
    if os.geteuid() != 0 or action not in ACTIONS:
        raise ValueError('Invalid image operation')
    reverse = action.endswith('rollback')
    base = activation.ENV_PATH.parent / 'data'
    config = recover(evidence, batch, snapshot_sha256)
    if not config.old_platform_explicit:
        raise ValueError('Explicit source budget required')
    fd = _POLICY.protected_parent(evidence / 'inputs.json')
    try:
        if stat.S_IMODE(os.fstat(fd).st_mode) != 0o700:
            raise ValueError('Private evidence directory required')
        inputs = _read(fd, 'inputs.json', 32 * 1024**2)
        if hashlib.sha256(inputs).hexdigest() != inputs_sha256:
            raise ValueError('Unapproved SQL inputs')
        doc = load(inputs, 32 * 1024**2)
        owner = doc['plans'][0]['owner']
        absent = load(_read(fd, 'absence.json', MAX_BYTES))
        with Publication(base, batch=(batch, owner)) as pub:
            parent = pub.journal.fd
            if '.quota-abort-' + batch in os.listdir(parent):
                raise ValueError('Source recovery already started')
            transition = None
            if action.startswith('recover-journal-'):
                records, transition = _preview_transition(pub.journal, reverse)
            else:
                records = pub.journal.read_batch()
            _verify_journal(batch, records, journal_sha256)
            _check_boot_paths(base)
            for path, expected in ((activation.ENV_PATH, config.old_env), (activation.POLICY_PATH, config.old_policy)):
                if _POLICY.read_environment(path).encode() != expected:
                    raise ValueError('Source policy drift')
            receipts = activation.read_receipts(parent, batch)
            if reverse:
                if not receipts[0] or not activation.committed(receipts, receipts[0], True):
                    raise ValueError('Restore configuration first')
                db = _read(fd, 'db-summary.json', MAX_BYTES)
                root = _read(fd, 'root-inventory.json', MAX_BYTES)
                summary = validate_cutover(config, root, db)
                proof = _read(fd, 'sql-rollback.sha256', 65).decode('ascii').removesuffix('\n')
                check_sql(batch, 'rollback', config, db, proof)
                check_budget(config, db, reverse=True)
                changed = {r['owner']: r for r in load(db)['owners'] if r['kind'] == 'allocated'}
                if set(changed) != {row['owner'] for row in records}:
                    raise ValueError('Rollback membership mismatch')
                for row in records:
                    activation._require_phase(dict(row, phase='published'), changed[row['owner']], 'published')
            elif any(value is not None for value in receipts):
                raise ValueError('Configuration phase already started')
            phases = REVERSE if reverse else FORWARD
            unchanged = {}
            actual = _build(pub, config, batch, doc['database'], absent, phases, unchanged=unchanged,
                            preview=records if transition else None)
            activation.check_unchanged(fd, batch, snapshot_sha256, unchanged)
            if reverse:
                published = [dict(row, phase='published') for row in records]
                expected = activation._evidence_token(batch, snapshot_sha256, summary, published, unchanged)
                if not activation.committed(receipts, expected, True):
                    raise ValueError('SQL and configuration receipts disagree')
            if actual != inputs:
                raise ValueError('Storage no longer matches approved inputs')
            if transition:
                return _commit_transition(pub.journal, reverse, transition)
            return _operations(pub, batch, journal_sha256, reverse, action.startswith('check-'))
    finally:
        os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=ACTIONS)
    parser.add_argument('batch')
    parser.add_argument('evidence', type=Path)
    for name in ('snapshot', 'journal', 'inputs'):
        parser.add_argument('--' + name + '-sha256', required=True)
    try:
        print(json.dumps(run(**vars(parser.parse_args()))))
    except (ValueError, KeyError, TypeError, IndexError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Image batch refused. Keep services stopped and inspect private evidence.\n')
