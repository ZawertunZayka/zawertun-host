"""Reversible offline relocation of verified originals. Never lifts the startup fence."""
import contextlib
import os
from pathlib import Path
import stat

import account_quota_publication as publication
import quota_config_activation as activation
from quota_config_plan import _POLICY
from quota_config_snapshot import recover
from quota_cutover_plan import load, validate_cutover


def _open_private(parent, name, stack):
    fd = os.open(name, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
    stack.callback(os.close, fd)
    info = os.fstat(fd)
    if info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o700:
        raise ValueError('Unprotected retention directory')
    return fd


@contextlib.contextmanager
def _checked(base, batch_id, snapshots, digest, root_json, db_json, *, restore, rolled_back):
    """Hold all publication locks through the caller's final operation."""
    if Path(base) != activation.ENV_PATH.parent / 'data' or type(restore) is not bool or type(rolled_back) is not bool:
        raise ValueError('Invalid retention request')
    plan = recover(snapshots, batch_id, digest)
    summary = validate_cutover(plan, root_json, db_json)
    changed = {row['owner']: row for row in load(db_json)['owners'] if row['kind'] == 'allocated'}
    if not changed:
        raise ValueError('Published batch required')
    with publication.Publication(base, batch=(batch_id, min(changed))) as pub, contextlib.ExitStack() as stack:
        parent = pub.journal.fd
        directory = '.quota-retained-' + batch_id
        try:
            vault = _open_private(parent, directory, stack)
        except FileNotFoundError:
            if restore:
                raise ValueError('Missing retention directory') from None
            vault = None

        # A crash can only leave an ordered prefix here. Reverse in the opposite order.
        sequence = []
        for record in pub.journal.read_batch():
            names = pub._names(record)
            sequence.extend([(pub.images, names['candidate' if rolled_back else 'old']), (pub.meta, names['old_manifest'])])
        parked = set() if vault is None else set(os.listdir(vault))
        if parked != {name for _, name in sequence[:len(parked)]}:
            raise ValueError('Unexpected retained inventory')
        records, unchanged = activation._verify_pools(
            pub, load(root_json), changed, retained_at=dict.fromkeys(parked, vault), rolled_back=rolled_back)
        if rolled_back:
            # Reconstruct the original activation digest after verified image rollback.
            records = [dict(record, phase='published') for record in records]
        token = activation._evidence_token(batch_id, digest, summary, records, unchanged)
        prefix = '.quota-config-' + batch_id
        receipts = [activation._optional(parent, prefix + suffix, 64)
                    for suffix in ('.begin', '.applied', '.reverse', '.restored')]
        expected_receipts = [token] * 4 if rolled_back else [token, token, None, None]
        if receipts != expected_receipts:
            raise ValueError('Committed configuration for selected direction required')
        files = []
        for path in (activation.ENV_PATH, activation.POLICY_PATH):
            fd = _POLICY.protected_parent(path)
            stack.callback(os.close, fd)
            files.append((fd, path.name))
        settings = (plan.old_env, plan.old_policy) if rolled_back else (plan.new_env, plan.new_policy)
        if activation._pair(files) != settings:
            raise ValueError('Live configuration drift')
        yield pub, vault, sequence, parked, plan


def relocate(base, batch_id, snapshots, digest, root_json, db_json, *, restore=False, rolled_back=False):
    """Retry with the saved activation bytes. Restore before reversing configuration."""
    with _checked(base, batch_id, snapshots, digest, root_json, db_json,
                  restore=restore, rolled_back=rolled_back) as checked:
        _move(checked, batch_id, restore)
        if rolled_back:
            return 'candidates_returned_fenced' if restore else 'candidates_retained_fenced'
        return 'originals_returned_fenced' if restore else 'originals_retained_fenced'


def _move(checked, batch_id, restore):
    """Reuse the verified inventory without a second full HDD scan."""
    with contextlib.ExitStack() as stack:
        pub, vault, sequence, parked, _ = checked
        parent = pub.journal.fd
        directory = '.quota-retained-' + batch_id
        if vault is None:
            os.mkdir(directory, 0o700, dir_fd=parent)
            vault = _open_private(parent, directory, stack)
        os.fsync(parent)
        # Seal previously observed renames too, including a retry after the last move.
        for fd in (vault, pub.images, pub.meta):
            os.fsync(fd)
        pending = reversed(sequence[:len(parked)]) if restore else sequence[len(parked):]
        for active, name in pending:
            source, target = (vault, active) if restore else (active, vault)
            publication.rename_noreplace(source, name, name, target=target)
        expected = set() if restore else {name for _, name in sequence}
        if set(os.listdir(vault)) != expected:
            raise ValueError('Incomplete retained inventory')
        os.fsync(vault)
