#!/usr/bin/env python3
"""Offline cancellation after prepare but before SQL apply, with no deletion or service start."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess

from account_quota_journal import BatchJournal, PENDING, TEMPORARY, identity, private_file
import account_quota_publication as publication
from account_quota_publication import Publication, manifest, rename_noreplace
import quota_config_activation as activation
from quota_activate import PLAN_LIMIT, _pinned
from quota_config_plan import _POLICY
from quota_config_snapshot import _read, recover
from quota_cutover_plan import MAX_BYTES, load
from quota_finalize import _check_boot_paths
from quota_images import _verify_journal
from quota_inputs import _build
from quota_retention import _open_private

ACTIONS = ('check', 'restore', 'recover-journal', 'close', 'verify-broker')
PHASES = ('published', 'publishing', 'rolling_back', 'rolled_back', 'verified')


def _source(fd, batch, config, plan_sha256, inputs_sha256):
    # The offline operator must obtain this transcript from a fresh verify-source.
    # A digest binds the reviewed bytes, it does not authenticate the SQL process.
    if {'db-summary.json', '.db-summary.json.next', 'sql-apply.sha256', 'sql-rollback.sha256',
            '.sql-apply.sha256.next', '.sql-rollback.sha256.next',
            'root-inventory.json', '.root-inventory.next'} & set(os.listdir(fd)):
        raise ValueError('Evidence of SQL apply or activation')
    raw = _pinned(fd, 'inputs.json', PLAN_LIMIT, inputs_sha256)
    doc = load(raw, PLAN_LIMIT)
    plan = load(_pinned(fd, 'plan.json', PLAN_LIMIT, plan_sha256), PLAN_LIMIT)
    expected = hashlib.sha256('\n'.join(('quota-source-v1', batch, config.old_env_sha256,
                                         plan_sha256)).encode()).hexdigest()
    if (_read(fd, 'sql-source.sha256', 64) != expected.encode()
            or plan['format'] != 'quota-maintenance-v1' or plan['database'] != doc['database']
            or plan['batch'] != batch or plan['sourceConfigSha256'] != config.old_env_sha256
            or [item['input'] for item in plan['plans']] != doc['plans']
            or [item['pool'] for item in plan['existing']] != doc['existing']):
        raise ValueError('Source transcript or plan differs')
    return raw, doc, load(_read(fd, 'absence.json', MAX_BYTES))


def _order(records):
    # Ordered forward prefix, at most one interrupted owner, then restored
    # owners and the untouched tail. Never publish an untouched candidate.
    phases = ''.join(str(PHASES.index(row['phase'])) for row in records)
    if not re.fullmatch('0*(1|2?3*)4*', phases) or any(row['aborted'] for row in records):
        raise ValueError('Invalid cancellation order')
    return [row for row in reversed(records) if row['phase'] in PHASES[:3]]


def _staged(store):
    before = _read(store.fd, PENDING, store.LIMIT)
    document = store._check(load(before, store.LIMIT))
    def canonical():
        return json.dumps(document, sort_keys=True, separators=(',', ':')).encode('ascii')
    remaining = _order(document['records'])
    if before != canonical() or not remaining:
        raise ValueError('Invalid interrupted cancellation')
    row = remaining[0]
    row['phase'] = 'rolled_back' if row['phase'] == 'rolling_back' else 'rolling_back'
    store._check(document)
    staged = _read(store.fd, TEMPORARY, store.LIMIT)
    if staged != canonical():
        raise ValueError('Unexpected cancellation journal step')
    return document['records'], (before, staged)


def _parking(pub, records, parked):
    names = set(os.listdir(pub.meta)) | parked
    sequence = []
    for row in records:
        files = pub._names(row)
        sequence.append((pub.images, files['candidate']))
        sequence.extend((pub.meta, files[k]) for k in ('old_manifest', 'new_manifest') if files[k] in names)
    if parked != {name for _, name in sequence[:len(parked)]}:
        raise ValueError('Unexpected retained files')
    return sequence


def _verify_closed(base, batch, config, doc, approved, required_bindings):
    """Check original mounts after a completed abort, without taking the running service lock."""
    from quota_boot import verify_mounted_inventory
    with contextlib.ExitStack() as stack:
        parent = _POLICY.protected_parent(base / PENDING)
        stack.callback(os.close, parent)
        archive = '.quota-closed-' + batch + '-abort'
        def closed():
            names = set(os.listdir(parent))
            if ({PENDING, TEMPORARY} & names
                    or {n for n in names if n.startswith('.quota-closed-' + batch + '-')} != {archive}
                    or any(x is not None for x in activation.read_receipts(parent, batch))):
                raise ValueError('Ambiguous cancellation state')
            return _read(parent, archive, BatchJournal.LIMIT)

        saved = closed()
        _open_private(parent, '.quota-abort-' + batch, stack)
        vault = _open_private(parent, '.quota-retained-' + batch, stack)
        journal = BatchJournal(base, batch, doc['plans'][0]['owner'])
        records = journal._check(load(saved, journal.LIMIT))['records']
        _verify_journal(batch, records, approved)
        if (_order(records) or doc['format'] != 'quota-inputs-v1' or doc['batch'] != batch
                or doc['sourceConfigSha256'] != config.old_env_sha256):
            raise ValueError('Incomplete abort or unrelated inputs')
        changed = {r['owner']: r for r in records}
        expected = {}
        for entry in doc['plans'] + doc['existing']:
            if 'sourceAbsenceRaw' in entry:
                continue
            owner = entry['owner']
            raw = entry['sourceManifestRaw'].encode()
            data = manifest(raw, entry)
            if (owner in expected or data['generation'] != entry['sourceGeneration']
                    or hashlib.sha256(raw).hexdigest() != entry['sourceManifestSha256']):
                raise ValueError('Source manifest mismatch')
            if 'transaction' in entry:
                row = changed.pop(owner)
                phase = 'verified' if row['phase'] == 'verified' else 'rolled_back'
                activation._require_phase(row, entry, phase)
                if (row['old_generation'] != data['generation'] or row['source_mib'] != data['quota_mib']
                        or row['source_manifest_sha256'] != entry['sourceManifestSha256']):
                    raise ValueError('Unrelated source generation')
                flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
                candidate = os.open('.quota-' + row['transaction'] + '.img', flags, dir_fd=vault)
                try:
                    info = os.fstat(candidate)
                    private_file(info)
                    if info.st_size != row['target_mib'] * publication.MIB:
                        raise ValueError('Unexpected retained capacity')
                finally:
                    os.close(candidate)
            elif data['quota_mib'] != 512:
                raise ValueError('Unexpected unchanged quota')
            expected[owner] = data
        if changed:
            raise ValueError('Missing source manifest')
        verify_mounted_inventory(base, (config.old_env, config.old_policy), expected, live=True,
                                 required_bindings=required_bindings)
        if closed() != saved:
            raise ValueError('Journal changed during recovery')
        return dict(broker_verified=True, services_started=False)


def run(action, batch, evidence, snapshot_sha256, journal_sha256, inputs_sha256, plan_sha256,
        *, required_bindings=None):
    identity(batch)
    if os.geteuid() != 0 or action not in ACTIONS:
        raise ValueError('Invalid source recovery request')
    config = recover(evidence, batch, snapshot_sha256)
    if not config.old_platform_explicit:
        raise ValueError('Explicit source budget required')
    base = activation.ENV_PATH.parent / 'data'
    directory = '.quota-retained-' + batch
    marker = '.quota-abort-' + batch
    with contextlib.ExitStack() as stack:
        fd = _POLICY.protected_parent(evidence / 'inputs.json')
        stack.callback(os.close, fd)
        if stat.S_IMODE(os.fstat(fd).st_mode) != 0o700:
            raise ValueError('Unprotected evidence directory')
        raw, doc, absent = _source(fd, batch, config, plan_sha256, inputs_sha256)
        if action == 'verify-broker':
            return _verify_closed(base, batch, config, doc, journal_sha256, required_bindings)
        pub = stack.enter_context(Publication(base, batch=(batch, doc['plans'][0]['owner'])))
        store = pub.journal
        parent = store.fd
        names = set(os.listdir(parent))
        if (any(name.startswith('.quota-closed-' + batch + '-') for name in names)
                or any(x is not None for x in activation.read_receipts(parent, batch))):
            raise ValueError('Activation already started')
        _check_boot_paths(base)
        for path, expected in ((activation.ENV_PATH, config.old_env), (activation.POLICY_PATH, config.old_policy)):
            if _POLICY.read_environment(path).encode() != expected:
                raise ValueError('Policy changed')
        if marker in names:
            _open_private(parent, marker, stack)
        elif action in ('recover-journal', 'close') or directory in names:
            raise ValueError('Missing source recovery intent')
        transition = None
        if action == 'recover-journal':
            records, transition = _staged(store)
        else:
            records = store.read_batch()
        _verify_journal(batch, records, journal_sha256)
        remaining = _order(records)
        if marker not in names and any(r['phase'] in ('rolled_back', 'rolling_back') for r in records):
            raise ValueError('Unknown rollback')
        vault = _open_private(parent, directory, stack) if directory in names else None
        parked = set() if vault is None else set(os.listdir(vault))
        if vault is not None and remaining:
            raise ValueError('Retention before source restoration')
        sequence = _parking(pub, records, parked)
        def verify(rows, retained):
            unchanged = {}
            actual = _build(pub, config, batch, doc['database'], absent, PHASES, unchanged=unchanged,
                            preview=rows, abort_vault=dict.fromkeys(retained, vault))
            activation.check_unchanged(fd, batch, snapshot_sha256, unchanged)
            if actual != raw:
                raise ValueError('Source inputs changed')
        verify(records, parked)
        if action == 'check':
            return dict(fenced=True, remaining=len(remaining), parked=len(parked))
        if transition:
            activation._seal(parent, TEMPORARY)
            if _staged(store)[1] != transition:
                raise ValueError('Staged cancellation changed')
            os.replace(TEMPORARY, PENDING, src_dir_fd=parent, dst_dir_fd=parent)
            os.fsync(parent)
            return dict(fenced=True, journal_recovered=True)
        if action == 'restore':
            if marker not in names:
                os.mkdir(marker, 0o700, dir_fd=parent)
            os.fsync(parent)
            for row in remaining:
                store.owner = row['owner']
                if store.read() != row:
                    raise ValueError('Source journal changed')
                pub.rollback()
            return dict(fenced=True, restored=len(remaining))
        if remaining:
            raise ValueError('Restore all original images first')
        if vault is None:
            os.mkdir(directory, 0o700, dir_fd=parent)
            vault = _open_private(parent, directory, stack)
        os.fsync(parent)
        for origin, name in sequence[len(parked):]:
            rename_noreplace(origin, name, name, target=vault)
        for directory_fd in (vault, pub.meta, pub.images):
            os.fsync(directory_fd)
        retained = set(os.listdir(vault))
        if retained != {name for _, name in sequence} or records != store.read_batch():
            raise ValueError('Incomplete retention')
        verify(records, retained)
        activation._seal(parent, PENDING)
        rename_noreplace(parent, PENDING, '.quota-closed-' + batch + '-abort')
        return dict(fenced=False, retained=len(retained), services_started=False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=ACTIONS)
    parser.add_argument('batch')
    parser.add_argument('evidence', type=Path)
    for name in ('snapshot', 'journal', 'inputs', 'plan'):
        parser.add_argument('--' + name + '-sha256', required=True)
    try:
        print(json.dumps(run(**vars(parser.parse_args()))))
    except (ValueError, KeyError, TypeError, IndexError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Cancellation refused. Keep services stopped and inspect private evidence.\n')
