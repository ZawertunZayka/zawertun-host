"""Offline configuration pair publication. The caller must attest the SQL snapshot
while all writers are stopped. This library never releases the migration fence.
"""
import contextlib
import hashlib
import json
import os
from pathlib import Path

import account_quota_publication as publication
from quota_config_plan import MAX_BYTES, _POLICY
from quota_config_snapshot import recover, _read, _write
from quota_cutover_plan import MAX_BYTES as INVENTORY_LIMIT, MAX_OWNERS, load, owner_map, validate_cutover

ENV_PATH = Path('/opt/zawertun-host/.env')
POLICY_PATH = Path('/etc/zawertun-storage-policy.env')


def collect_root(base, batch_id, snapshots, digest, db_json, absence_json):
    """Build deterministic post-SQL evidence without rehashing image blocks.

    The caller retains the original absence attestations as a JSON map of
    owner UUID to exact source string. Activation still reopens the inventory
    and verifies detached images, retained originals and hashes under lock.
    """
    if Path(base) != ENV_PATH.parent / 'data':
        raise ValueError('Journal outside the configured installation')
    plan = recover(snapshots, batch_id, digest)
    db = load(db_json)
    absent = load(absence_json)
    if not isinstance(db, dict) or not isinstance(absent, dict) or len(absent) > MAX_OWNERS:
        raise ValueError('Invalid quota inventories')
    rows = owner_map(db.get('owners'))
    changed = {owner for owner, row in rows.items() if row.get('kind') == 'allocated'}
    if not changed:
        raise ValueError('Published image batch required')
    with publication.Publication(base, batch=(batch_id, min(changed))) as publisher:
        records = publisher.journal.read_batch()
        if {r['owner'] for r in records} != changed:
            raise ValueError('Batch membership mismatch')
        images = set()
        metadata = {'.writer.lock'}
        for record in records:
            _require_phase(record, rows[record['owner']], 'published')
            names = publisher._names(record)
            images.add(names['old'])
            metadata.add(names['old_manifest'])
        entries = []
        size = 0
        for owner in sorted(rows):
            if owner in absent:
                entry = {'owner': owner, 'absenceRaw': absent.pop(owner)}
            else:
                name = owner + '.json'
                current = publisher._file(publisher.meta, name, raw=True)
                if current is None:
                    raise ValueError('Missing published manifest or explicit absence')
                size += len(current[1])
                if size > INVENTORY_LIMIT:
                    raise ValueError('Oversized manifest inventory')
                data = publication.manifest(current[1], {'owner': owner})
                entry = {'owner': owner, 'manifest': data}
                images.add(owner + '.img')
                metadata.add(name)
            entries.append(entry)
        if absent:
            raise ValueError('Unrelated absence evidence')
        _check_names(publisher, images, metadata)
        raw = json.dumps({'format': 'quota-root-inventory-v1', 'complete': True, 'owners': entries},
                         sort_keys=True, separators=(',', ':')).encode()
        validate_cutover(plan, raw, db_json)
        return raw


def _check_names(publisher, images, metadata):
    if set(os.listdir(publisher.images)) != images or set(os.listdir(publisher.meta)) != metadata:
        raise ValueError('Unexpected active inventory')


def _require_phase(record, row, phase):
    if (record['phase'] != phase or record['transaction'] != row.get('transaction')
            or record['source_mib'] != row.get('sourceQuotaMb') or record['target_mib'] != row.get('targetQuotaMb')
            or record['new_generation'] != row.get('targetGeneration')):
        raise ValueError('Uncommitted or unrelated batch member')


UNCHANGED = 'unchanged-pools.json'
UNCHANGED_STAGE = '.unchanged-pools.next'


def unchanged_receipt(batch, digest, unchanged):
    return json.dumps(dict(format='quota-unchanged-v1', batch=batch, snapshot=digest, pools=unchanged),
                      sort_keys=True, separators=(',', ':')).encode('ascii')


def check_unchanged(fd, batch, digest, unchanged):
    """Only verified export may set this baseline, before publishing SQL inputs."""
    expected = unchanged_receipt(batch, digest, unchanged) if unchanged else None
    if (_optional(fd, UNCHANGED_STAGE, INVENTORY_LIMIT) is not None
            or _optional(fd, UNCHANGED, INVENTORY_LIMIT) != expected):
        raise ValueError('Stale activation evidence for unchanged pools')


def _verify_pools(publisher, root, changed, snapshots, digest, *, retained_at=None, rolled_back=False):
    retained_at = retained_at or {}
    records = publisher.journal.read_batch()
    if {r['owner'] for r in records} != set(changed):
        raise ValueError('Batch membership mismatch')
    manifests = {r['owner']: r['manifest'] for r in root['owners'] if 'manifest' in r}
    remaining = dict(manifests)
    # Published batches retain exactly one rollback pair per changed pool.
    images = {owner + '.img' for owner in manifests}
    metadata = {owner + '.json' for owner in manifests} | {'.writer.lock'}
    for record in records:
        names = publisher._names(record)
        images.add(names['candidate' if rolled_back else 'old'])
        metadata.add(names['old_manifest'])
    _check_names(publisher, images - retained_at.keys(), metadata - retained_at.keys())
    for record in records:
        owner = record['owner']
        _require_phase(record, changed[owner], 'rolled_back' if rolled_back else 'published')
        inspect = publisher._inspect_rollback_record if rolled_back else publisher._inspect_record
        if inspect(record, retained_at=retained_at)['new_data'] != remaining.pop(owner):
            raise ValueError('Active manifest drift')
    # No copy journal exists for these owners. Reuse the hashes read here
    # for the verified export check as well as the activation token.
    unchanged = {}
    for owner, expected in remaining.items():
        publisher.require_detached(owner, [owner + ".img"])
        current = publisher._file(publisher.meta, owner + '.json', raw=True)
        if current is None or publication.manifest(current[1], {'owner': owner}) != expected:
            raise ValueError('Unchanged manifest drift')
        image_hash = publisher._file(publisher.images, owner + '.img', expected['quota_mib'] * publication.MIB)
        if image_hash is None:
            raise ValueError('Missing unchanged pool')
        unchanged[owner] = {'image': image_hash, 'manifest': current[0]}
    fd = _POLICY.protected_parent(Path(snapshots) / UNCHANGED)
    try:
        check_unchanged(fd, publisher.journal.batch_id, digest, unchanged)
    finally:
        os.close(fd)
    return records, unchanged


def _optional(fd, name, maximum):
    try:
        return _read(fd, name, maximum)
    except FileNotFoundError:
        return None


RECEIPTS = ('.begin', '.applied', '.reverse', '.restored', '.interrupted')


def read_receipts(fd, batch):
    return tuple(_optional(fd, '.quota-config-' + batch + suffix, 64) for suffix in RECEIPTS)


def committed(receipts, token, rollback):
    if not rollback:
        return receipts == (token, token, None, None, None)
    # An interrupted activation must never manufacture a successful apply.
    return receipts in ((token, token, token, token, None),
                        (token, None, token, token, token))


def _seal(fd, name):
    file = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
    try:
        os.fsync(file)
    finally:
        os.close(file)
    os.fsync(fd)


def _receipt(fd, name, token):
    if _optional(fd, name, 64) is None:
        _write(fd, name, token)
    if _read(fd, name, 64) != token:
        raise ValueError('Configuration receipt mismatch')
    _seal(fd, name)


def _pair(files):
    return tuple(_read(fd, name, MAX_BYTES) for fd, name in files)


def _commit(files, before, after, batch, rollback):
    current = _pair(files)
    middle = (after[0], before[1])
    if current not in (before, middle, after):
        raise ValueError('Configuration drift')
    for index in ((1, 0) if rollback else (0, 1)):
        fd, name = files[index]
        target = (before if rollback else after)[index]
        if current[index] != target:
            temp = f'.quota-{batch}-{index}-{"restore" if rollback else "apply"}'
            if _optional(fd, temp, MAX_BYTES) is None:
                _write(fd, temp, target)
            if _read(fd, temp, MAX_BYTES) != target or _pair(files) != current:
                raise ValueError('Unexpected staged or live settings')
            _seal(fd, temp)
            os.replace(temp, name, src_dir_fd=fd, dst_dir_fd=fd)
            current = tuple(target if i == index else value for i, value in enumerate(current))
        _seal(fd, name)
        if _pair(files) != current:
            raise ValueError('Configuration changed during publication')


def _evidence_token(batch_id, digest, summary, records, unchanged):
    evidence = [batch_id, digest, summary.root_inventory_sha256, summary.db_summaries_sha256, records]
    # Preserve existing receipts only when no unchanged pools were omitted.
    if unchanged:
        evidence.append(unchanged)
    return hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest().encode()


def activate(base, batch_id, snapshots, digest, root_json, db_json, *, rollback=False):
    """Use exactly the same reviewed post-SQL evidence for recovery and rollback."""
    if Path(base) != ENV_PATH.parent / 'data':
        raise ValueError('Journal outside the configured installation')
    if type(rollback) is not bool:
        raise ValueError('Explicit boolean direction required')
    plan = recover(snapshots, batch_id, digest)
    summary = validate_cutover(plan, root_json, db_json)
    changed = {r['owner']: r for r in load(db_json)['owners'] if r['kind'] == 'allocated'}
    if not changed:
        raise ValueError('Published image batch required')
    with publication.Publication(base, batch=(batch_id, next(iter(changed)))) as publisher, contextlib.ExitStack() as stack:
        records, unchanged = _verify_pools(publisher, load(root_json), changed, snapshots, digest)
        fd = publisher.journal.fd
        token = _evidence_token(batch_id, digest, summary, records, unchanged)
        files = []
        for path in (ENV_PATH, POLICY_PATH):
            parent = _POLICY.protected_parent(path)
            stack.callback(os.close, parent)
            files.append((parent, path.name))
        before, after = (plan.old_env, plan.old_policy), (plan.new_env, plan.new_policy)
        prefix = '.quota-config-' + batch_id
        names = [prefix + suffix for suffix in RECEIPTS]
        receipts = read_receipts(fd, batch_id)
        begin, applied, reverse, restored, interrupted = receipts
        if any(value not in (None, token) for value in receipts):
            raise ValueError('Stale activation evidence')
        current = _pair(files)
        if begin is None:
            if rollback or applied or reverse or restored or interrupted or current != before:
                raise ValueError('Missing activation intent or stale configuration')
        if interrupted and (applied or not rollback):
            raise ValueError('Conflicting activation direction')
        if reverse and not (applied or interrupted):
            raise ValueError('Missing prior activation outcome')
        if restored and (not reverse or current != before):
            raise ValueError('Inconsistent restoration receipt')
        if applied and not reverse and current != after:
            raise ValueError('Inconsistent publication receipt')
        if not rollback and reverse:
            raise ValueError('Already reversing configuration')
        _receipt(fd, names[0], token)
        if rollback:
            if applied is None:
                _receipt(fd, names[4], token)
            _receipt(fd, names[2], token)
        _commit(files, before, after, batch_id, rollback)
        _receipt(fd, names[3 if rollback else 1], token)
        return 'restored_fenced' if rollback else 'activated_fenced'
