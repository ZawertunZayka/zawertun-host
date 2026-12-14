#!/usr/bin/env python3
"""Offline only. Prepare detached account images without replacing originals."""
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
import quota_candidate
import quota_config_activation as activation
from quota_config_plan import _POLICY
from quota_config_snapshot import _read, recover
from quota_cutover_plan import load
from quota_finalize import _check_boot_paths
from quota_inputs import save_evidence


def _inventory(pub, source, batch):
    records, images, projects = [], set(), set()
    for name in sorted(set(os.listdir(pub.meta)) - {'.writer.lock'}):
        owner = name.removesuffix('.json')
        identity(owner)
        if name != owner + '.json':
            raise ValueError('Unexpected metadata')
        digest, raw = pub._file(pub.meta, name, raw=True)
        data = publication.manifest(raw, {'owner': owner})
        if (json.dumps(data, separators=(',', ':')).encode() != raw or projects.intersection(data['projects'])
                or data['quota_mib'] not in (source, 512)):
            raise ValueError('Unplanned account or duplicate binding')
        projects.update(data['projects'])
        image = owner + '.img'
        images.add(image)
        pub.require_detached(owner, [image])
        checksum = pub._file(pub.images, image, data['quota_mib'] * publication.MIB)
        if checksum is None:
            raise ValueError('Missing source')
        if data['quota_mib'] == 512:
            continue
        tx = str(uuid.uuid5(uuid.UUID(batch), 'image-v1/' + owner))
        records.append(dict(format='account-quota-copy-v1', owner=owner, transaction=tx,
                            old_generation=data['generation'], new_generation=str(uuid.uuid5(uuid.UUID(tx), 'target')),
                            source_mib=source, target_mib=512, source_sha256=checksum,
                            source_manifest_sha256=digest, candidate_sha256=None, phase='copying', aborted=False))
    if not records or len(images) > 512:
        raise ValueError('Unsupported batch')
    return records, images


def _receipt(fd, row):
    saved = load(_read(fd, 'candidate-' + row['transaction'] + '.json', 4096))
    if (saved.get('inventory') != quota_candidate.INVENTORY or saved['source'] != row['source_sha256']
            or not re.fullmatch('[a-f0-9]{64}', saved['target'])
            or not re.fullmatch(r'quota-candidate-[a-z0-9_]{8}', saved['staging'])
            or (row['phase'] == 'verified' and saved['target'] != row['candidate_sha256'])):
        raise ValueError('Invalid staging evidence')
    return saved


def _stage(pub, row, fd):
    names = pub._names(row)
    dest = names['candidate']
    pub.require_detached(row['owner'], [dest])
    receipt = 'candidate-' + row['transaction'] + '.json'
    staged = '.' + receipt + '.next'
    partial = activation._optional(fd, staged, 4096)
    if partial is not None:
        save_evidence(fd, receipt, staged, partial, 4096)
    if activation._optional(fd, receipt, 4096) is None:
        if dest in os.listdir(pub.images):
            raise ValueError('Candidate without receipt')
        source = os.open(names['active'], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=pub.images)
        try:
            result = quota_candidate.stage('image', row['source_sha256'], source_fd=source)
        finally:
            os.close(source)
        name = result['staging']
        if not re.fullmatch(r'quota-candidate-[a-z0-9_]{8}', name):
            raise ValueError('Unexpected staging directory')
        directory = _POLICY.protected_parent(quota_candidate.STAGING / name / 'report.json')
        try:
            report = load(_read(directory, 'report.json', 4096))
        finally:
            os.close(directory)
        if (report.get('inventory') != quota_candidate.INVENTORY
                or report['source_sha256'] != row['source_sha256'] or report['source_mib'] != row['source_mib']
                or report['input_kind'] != 'image' or report['image_rollback_verified'] is not True
                or report['target_mib'] != 512):
            raise ValueError('Candidate not derived from source')
        raw = json.dumps(dict(staging=name, source=row['source_sha256'], target=report['candidate_sha256'],
                              inventory=report['inventory'])).encode()
        save_evidence(fd, receipt, staged, raw, 4096)
    saved = _receipt(fd, row)
    path = quota_candidate.STAGING / saved['staging'] / 'candidate.img'
    parent = _POLICY.protected_parent(path)
    try:
        if stat.S_IMODE(os.fstat(parent).st_mode) != 0o700:
            raise ValueError('Private staging required')
        if dest not in os.listdir(pub.images):
            pub.require_detached(row['owner'], [path])
            if pub._file(parent, path.name, 512 * publication.MIB) != saved['target']:
                raise ValueError('Staged copy changed')
            publication.rename_noreplace(parent, path.name, dest, target=pub.images)
        if path.name in os.listdir(parent) or pub._file(pub.images, dest, 512 * publication.MIB) != saved['target']:
            raise ValueError('Candidate transfer incomplete')
        os.fsync(parent)
        os.fsync(pub.images)
    finally:
        os.close(parent)
    pub.journal.owner = row['owner']
    pub.journal.transition(row['transaction'], 'copying', row['old_generation'], 'verified',
                           candidate_sha256=saved['target'])


def prepare(batch, evidence, snapshot_sha256):
    identity(batch)
    config = recover(evidence, batch, snapshot_sha256)
    source = int(_POLICY.parse_policy(config.old_policy.decode())['USER_STORAGE_MB'])
    if not config.old_platform_explicit or not 512 < source <= 4096:
        raise ValueError('Unsupported source')
    base = activation.ENV_PATH.parent / 'data'
    fd = _POLICY.protected_parent(evidence / 'inputs.json')
    try:
        if stat.S_IMODE(os.fstat(fd).st_mode) != 0o700:
            raise ValueError('Private evidence required')
        with publication.Publication(base, batch=(batch, batch)) as pub:
            _check_boot_paths(base)
            for path, expected in ((activation.ENV_PATH, config.old_env), (activation.POLICY_PATH, config.old_policy)):
                if _POLICY.read_environment(path).encode() != expected:
                    raise ValueError('Source policy drift')
            names = set(os.listdir(pub.journal.fd))
            if TEMPORARY in names or any(name.startswith(('.quota-config-'+batch, '.quota-closed-'+batch)) for name in names):
                raise ValueError('Conflicting migration')
            if os.stat(quota_candidate.STAGING).st_dev != os.fstat(pub.images).st_dev:
                raise ValueError('Staging must share the image filesystem')
            expected, originals = _inventory(pub, source, batch)
            pub.journal.owner = expected[0]['owner']
            actual = set(os.listdir(pub.images))
            if PENDING not in names:
                if actual != originals:
                    raise ValueError('Unexpected source inventory')
                pub.journal.begin_batch(expected)
            records = pub.journal.read_batch()
            if (any(r['phase'] not in ('copying', 'verified') for r in records)
                    or [dict(r, phase='copying', candidate_sha256=None) for r in records] != expected):
                raise ValueError('Source or intent changed')
            if actual - originals - {pub._names(r)['candidate'] for r in records}:
                raise ValueError('Unexpected candidate')
            for row in records:
                if row['phase'] == 'verified':
                    _receipt(fd, row)
                    pub._inspect_record(row)
            for row in records:
                if row['phase'] == 'copying':
                    _stage(pub, row, fd)
            if any(row['phase'] != 'verified' for row in pub.journal.read_batch()):
                raise ValueError('Incomplete batch')
            raw = _read(pub.journal.fd, PENDING, BatchJournal.LIMIT)
            save_evidence(fd, 'journal-verified.json', '.verified.next', raw, BatchJournal.LIMIT)
            return dict(verified=len(records), journal_sha256=hashlib.sha256(raw).hexdigest(), fenced=True)
    finally:
        os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('batch')
    parser.add_argument('evidence', type=Path)
    parser.add_argument('--snapshot-sha256', required=True)
    try:
        print(json.dumps(prepare(**vars(parser.parse_args()))))
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Preparation refused. Keep services stopped and inspect private evidence.\n')
