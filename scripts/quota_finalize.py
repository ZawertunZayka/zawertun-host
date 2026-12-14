"""Last offline step only. Never invoke after admitting writers.

The trusted maintenance caller must supply the fresh verifyQuotaBatch result
from the isolated SQL phase and keep services stopped across phases. Its SHA
binds the transcript, not the identity or freshness of the SQL producer.
"""
import hashlib
import os
from pathlib import Path

import account_quota_publication as publication
from account_quota_journal import PENDING
from quota_config_activation import _seal
from quota_config_plan import _POLICY
from quota_cutover_plan import load
from quota_retention import _checked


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


def finalize(base, batch_id, snapshots, digest, root_json, db_json, *, direction, sql_check):
    """Atomically archive the pending journal. No service starts or file deletion."""
    if direction not in ('apply', 'rollback'):
        raise ValueError('Explicit final direction required')
    reverse = direction == 'rollback'
    with _checked(base, batch_id, snapshots, digest, root_json, db_json,
                  restore=False, rolled_back=reverse) as checked:
        pub, vault, sequence, parked, plan = checked
        if vault is None or len(parked) != len(sequence):
            raise ValueError('Retention is incomplete')
        expected = hashlib.sha256('\n'.join((
            'quota-verified-v1', batch_id, direction, plan.old_env_sha256,
            hashlib.sha256(db_json).hexdigest())).encode()).hexdigest()
        if type(sql_check) is not str or sql_check != expected:
            raise ValueError('SQL verification does not match batch')
        if not plan.old_platform_explicit:
            raise ValueError('Explicit rollback budget required')
        policy = _POLICY.parse_policy((plan.old_policy if reverse else plan.new_policy).decode())
        committed = sum(row['sourceQuotaMb' if reverse else 'targetQuotaMb']
                        for row in load(db_json)['owners']
                        if row['kind'] in ('allocated', 'unchanged_allocated') or row['approvedReservations'])
        if committed > int(policy['PLATFORM_STORAGE_MB']):
            raise ValueError('Selected storage budget exceeded')
        _check_boot_paths(Path(base))
        parent = pub.journal.fd
        opposite = 'apply' if reverse else 'rollback'
        try:
            os.stat('.quota-closed-' + batch_id + '-' + opposite, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise ValueError('Opposite direction already completed')
        for fd in (vault, pub.images, pub.meta):
            os.fsync(fd)
        _seal(parent, PENDING)
        # One same-directory rename is the release point. No other state
        # needs to be written afterwards, even if the caller loses its reply.
        archive = '.quota-closed-' + batch_id + '-' + direction
        publication.rename_noreplace(parent, PENDING, archive)
        return archive
