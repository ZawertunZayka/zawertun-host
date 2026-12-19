"""Last offline step only. Never invoke after admitting writers.

The trusted maintenance caller must supply the fresh verifyQuotaBatch result
from the isolated SQL phase and keep services stopped across phases. Its SHA
binds the transcript, not the identity or freshness of the SQL producer.
"""
import hashlib
import os
from pathlib import Path

import account_quota_publication as publication
from account_quota_journal import PENDING, BatchJournal
from quota_config_activation import _seal
from quota_config_plan import _POLICY
from quota_cutover_plan import load
from quota_retention import _checked, _move
from quota_config_snapshot import _read


def check_sql(batch_id, direction, plan, db_json, sql_check):
    expected = hashlib.sha256('\n'.join((
        'quota-verified-v1', batch_id, direction, plan.old_env_sha256,
        hashlib.sha256(db_json).hexdigest())).encode()).hexdigest()
    if type(sql_check) is not str or sql_check != expected:
        raise ValueError('SQL verification does not match batch')


def check_budget(plan, db_json, *, reverse):
    if not plan.old_platform_explicit:
        raise ValueError('Explicit rollback budget required')
    policy = _POLICY.parse_policy((plan.old_policy if reverse else plan.new_policy).decode())
    committed = sum(row['sourceQuotaMb' if reverse else 'targetQuotaMb']
                    for row in load(db_json)['owners']
                    if row['kind'] in ('allocated', 'unchanged_allocated') or row['approvedReservations'])
    if committed > int(policy['PLATFORM_STORAGE_MB']):
        raise ValueError('Selected storage budget exceeded')


def _check_boot_paths(base):
    for name in ('images', 'accounts', 'projects'):
        path = base / name
        if not os.path.lexists(path):
            continue
        if path.is_symlink() or not path.is_dir() or os.path.ismount(path):
            raise ValueError('Invalid storage boot path')
        for child in path.iterdir():
            if (name == 'images' or child.is_symlink() or not child.is_dir()
                    or os.path.ismount(child) or any(child.iterdir())):
                raise ValueError('Storage boot path occupied')


def check_release_direction(names, batch, direction):
    prefix = '.quota-closed-' + batch + '-'
    if ('.quota-abort-' + batch in names
            or any(name.startswith(prefix) and name != prefix + direction for name in names)):
        raise ValueError('Opposite direction or cancellation already recorded')


def finalize(base, batch_id, snapshots, digest, root_json, db_json, *, direction, sql_check):
    """Atomically archive the pending journal. No service starts or file deletion."""
    return _finish(base, batch_id, snapshots, digest, root_json, db_json, direction, sql_check, None, False)


def close_batch(base, batch_id, snapshots, digest, root_json, db_json, *, direction, sql_check,
                journal_sha256, dry_run=True, capture=None):
    """Validate first, then optionally finish retention and release under one lock."""
    if capture is not None and (dry_run is not True or not callable(capture)):
        raise ValueError('Capture requires a fenced dry run')
    if type(dry_run) is not bool or not isinstance(journal_sha256, str) or len(journal_sha256) != 64:
        raise ValueError('Explicit journal digest and boolean dry run required')
    return _finish(base, batch_id, snapshots, digest, root_json, db_json, direction, sql_check,
                   journal_sha256, dry_run, capture)


def _finish(base, batch_id, snapshots, digest, root_json, db_json, direction, sql_check,
            journal_sha256, dry_run, capture=None):
    if direction not in ('apply', 'rollback'):
        raise ValueError('Explicit final direction required')
    reverse = direction == 'rollback'
    with _checked(base, batch_id, snapshots, digest, root_json, db_json,
                  restore=False, rolled_back=reverse) as checked:
        pub, vault, sequence, parked, plan = checked
        if journal_sha256 is None and (vault is None or len(parked) != len(sequence)):
            raise ValueError('Retention is incomplete')
        check_sql(batch_id, direction, plan, db_json, sql_check)
        check_budget(plan, db_json, reverse=reverse)
        _check_boot_paths(Path(base))
        parent = pub.journal.fd
        check_release_direction(os.listdir(parent), batch_id, direction)
        archive = '.quota-closed-' + batch_id + '-' + direction
        if journal_sha256 is not None:
            if archive in os.listdir(parent):
                raise FileExistsError('Archive already exists')
            raw = _read(parent, PENDING, BatchJournal.LIMIT)
            if hashlib.sha256(raw).hexdigest() != journal_sha256:
                raise ValueError('Unexpected quota journal')
            if dry_run:
                if capture is not None:
                    capture(raw)
                    return 'captured_fenced'
                return 'checked_fenced'
            _move(checked, batch_id, False)
            if _read(parent, PENDING, BatchJournal.LIMIT) != raw:
                raise ValueError('Journal changed during retention')
        if vault is not None:
            os.fsync(vault)
        for fd in (pub.images, pub.meta):
            os.fsync(fd)
        _seal(parent, PENDING)
        publication.rename_noreplace(parent, PENDING, archive)
        return archive
