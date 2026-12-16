#!/usr/bin/env python3
"""Build a private SQL input file from a complete, fenced storage batch."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import uuid

import account_quota_publication as publication
from account_quota_journal import BatchJournal, PENDING, TEMPORARY, identity
import quota_config_activation as activation
from quota_config_plan import _POLICY
from quota_config_snapshot import _read, _write, recover
from quota_cutover_plan import MAX_BYTES, absence, load
from quota_finalize import _check_boot_paths


def _hash(raw):
    return hashlib.sha256(raw).hexdigest()


def _rollback(batch, transaction):
    return str(uuid.uuid5(uuid.UUID(batch), 'quota-rollback-v1/' + transaction))


def _build(pub, config, batch, database, absent, phase, *, unchanged, preview=None, abort_vault=None):
    source = int(_POLICY.parse_policy(config.old_policy.decode())['USER_STORAGE_MB'])
    plans, existing = [], []
    images, metadata, owners, projects = set(), {'.writer.lock'}, set(), set()
    phases = (phase,) if isinstance(phase, str) else phase
    actual_images, actual_meta = set(os.listdir(pub.images)), set(os.listdir(pub.meta))
    if abort_vault and set(abort_vault).intersection(actual_images | actual_meta):
        raise ValueError('Duplicate parked file')
    for row in (pub.journal.read_batch() if preview is None else preview):
        if row['phase'] not in phases or row['source_mib'] != source or row['target_mib'] != 512:
            raise ValueError('Batch phase or quota mismatch')
        reverse = row['phase'] in ('rolling_back', 'rolled_back')
        if abort_vault is not None and (reverse or row['phase'] == 'verified'):
            # An untouched owner and a restored owner both have the source active.
            view = pub._inspect_rollback_record(dict(row, phase='rolled_back') if not reverse else row,
                                                retained_at=abort_vault)
        else:
            view = pub._inspect_rollback_record(row) if reverse else pub._inspect_record(row)
        names = view['names']
        # The inspector checked each possible file and rejected ambiguous states.
        # An interrupted rename may temporarily leave no active image.
        images.update(actual_images.intersection(names[k] for k in ('active', 'old', 'candidate')))
        metadata.add(names['manifest'])
        if abort_vault is not None:
            if row['phase'] == 'verified' and (view.get('retained') or view.get('temporary')):
                raise ValueError('Unexpected publication for untouched owner')
            for key, present in (('old_manifest', view.get('retained')), ('new_manifest', view.get('temporary'))):
                if present and names[key] not in abort_vault:
                    metadata.add(names[key])
        else:
            if row['phase'] in ('published', 'rolling_back', 'rolled_back') or view.get('retained'):
                metadata.add(names['old_manifest'])
            if view.get('temporary') and not reverse:
                metadata.add(names['new_manifest'])
        if view.get('restore_temporary'):
            metadata.add(names['restore_manifest'])
        owners.add(row['owner'])
        bindings = view['new_data']['projects']
        if projects.intersection(bindings):
            raise ValueError('Duplicate project')
        projects.update(bindings)
        plans.append(dict(owner=row['owner'], transaction=row['transaction'],
                          rollbackTransaction=_rollback(batch, row['transaction']),
                          sourceGeneration=row['old_generation'], targetGeneration=row['new_generation'],
                          sourceQuotaMb=source, targetQuotaMb=512, sourceManifestRaw=view['old_raw'].decode(),
                          sourceManifestSha256=row['source_manifest_sha256']))

    for name in sorted(actual_meta - metadata):
        if not name.endswith('.json') or len(owners) >= 512:
            raise ValueError('Unexpected metadata')
        owner = name[:-5]
        identity(owner)
        image = owner + '.img'
        pub.require_detached(owner, [image])
        digest, raw = pub._file(pub.meta, name, raw=True)
        data = publication.manifest(raw, {'owner': owner})
        image_hash = pub._file(pub.images, image, 512 * publication.MIB)
        if data['quota_mib'] != 512 or image_hash is None:
            raise ValueError('Missing or unplanned pool')
        unchanged[owner] = {'image': image_hash, 'manifest': digest}
        if projects.intersection(data['projects']):
            raise ValueError('Duplicate project')
        projects.update(data['projects'])
        existing.append(dict(owner=owner, sourceGeneration=data['generation'],
                             sourceManifestRaw=raw.decode(), sourceManifestSha256=digest))
        owners.add(owner)
        images.add(image)
        metadata.add(name)
    activation._check_names(pub, images, metadata)
    if not isinstance(absent, dict) or len(owners) + len(absent) > 512 or owners.intersection(absent):
        raise ValueError('Invalid absence inventory')
    for owner, raw in sorted(absent.items()):
        identity(owner)
        if not isinstance(raw, str):
            raise ValueError('Invalid absence evidence')
        digest = _hash(raw.encode())
        absence(raw, owner, dict(transaction=None, sourceAbsenceSha256=digest), config, source)
        tx = load(raw.encode(), 4096)['transaction']
        plans.append(dict(owner=owner, transaction=tx, rollbackTransaction=_rollback(batch, tx),
                          sourceQuotaMb=source, targetQuotaMb=512, sourceConfigSha256=config.old_env_sha256,
                          sourceAbsenceSha256=digest, sourceAbsenceRaw=raw))
    ids = {batch}
    for entry in plans:
        ids.update((entry['transaction'], entry['rollbackTransaction']))
    if len(ids) != 1 + 2 * len(plans):
        raise ValueError('Duplicate transaction')
    raw = json.dumps(dict(format='quota-inputs-v1', batch=batch, database=database,
                          sourceConfigSha256=config.old_env_sha256, plans=plans, existing=existing),
                     separators=(',', ':'), ensure_ascii=False).encode()
    if len(raw) > 32 * 1024**2:
        raise ValueError('Oversized SQL input')
    return raw


def save_evidence(fd, dest, staged, raw, limit):
    """Publish exact bytes once, recovering a complete private staging file."""
    names = set(os.listdir(fd))
    if dest in names and staged in names:
        raise ValueError('Ambiguous private evidence')
    name = dest if dest in names else staged
    if name not in names:
        _write(fd, staged, raw)
    if _read(fd, name, limit) != raw:
        raise ValueError('Saved private evidence mismatch')
    # Seal a complete stage even if an earlier process died before fsync.
    activation._seal(fd, name)
    if name == staged:
        publication.rename_noreplace(fd, staged, dest)
    os.fsync(fd)


def export(batch, evidence, snapshot_sha256, database, phase):
    identity(batch)
    if (os.geteuid() != 0 or phase not in ('verified', 'published')
            or not re.fullmatch('[a-zA-Z0-9_-]{1,63}', database)):
        raise ValueError('Invalid export request')
    base = activation.ENV_PATH.parent / 'data'
    config = recover(evidence, batch, snapshot_sha256)
    if not config.old_platform_explicit:
        raise ValueError('Explicit source budget required')
    parent = _POLICY.protected_parent(base / PENDING)
    try:
        journal = _read(parent, PENDING, BatchJournal.LIMIT)
        owner = load(journal, BatchJournal.LIMIT)['records'][0]['owner']
    finally:
        os.close(parent)
    with publication.Publication(base, batch=(batch, owner)) as pub:
        if TEMPORARY in os.listdir(pub.journal.fd) or _read(pub.journal.fd, PENDING, BatchJournal.LIMIT) != journal:
            raise ValueError('Unstable journal')
        _check_boot_paths(base)
        for path, expected in ((activation.ENV_PATH, config.old_env), (activation.POLICY_PATH, config.old_policy)):
            if _POLICY.read_environment(path).encode() != expected:
                raise ValueError('Source policy drift')
        fd = _POLICY.protected_parent(evidence / 'inputs.json')
        try:
            if stat.S_IMODE(os.fstat(fd).st_mode) != 0o700:
                raise ValueError('Private evidence required')
            absent = load(_read(fd, 'absence.json', MAX_BYTES))
            unchanged = {}
            raw = _build(pub, config, batch, database, absent, phase, unchanged=unchanged)
            # Never backfill a missing receipt for an already reviewed or staged
            # input file. A crash before inputs publication can resume the receipt.
            if (unchanged and phase == 'verified'
                    and not {'inputs.json', '.inputs.next'}.intersection(os.listdir(fd))):
                save_evidence(fd, activation.UNCHANGED, activation.UNCHANGED_STAGE,
                              activation.unchanged_receipt(batch, snapshot_sha256, unchanged), MAX_BYTES)
            activation.check_unchanged(fd, batch, snapshot_sha256, unchanged)
            save_evidence(fd, 'inputs.json', '.inputs.next', raw, 32 * 1024**2)
            return _hash(raw)
        finally:
            os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('batch')
    parser.add_argument('evidence', type=Path)
    parser.add_argument('database')
    parser.add_argument('phase', choices=('verified', 'published'))
    parser.add_argument('--snapshot-sha256', required=True)
    try:
        print(export(**vars(parser.parse_args())))
    except (ValueError, KeyError, IndexError, TypeError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Quota input export refused. Keep services stopped and inspect private evidence.\n')
