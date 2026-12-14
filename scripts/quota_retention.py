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


def relocate(base, batch_id, snapshots, digest, root_json, db_json, *, restore=False):
    """Retry with the saved activation bytes. Restore before reversing configuration."""
    if Path(base) != activation.ENV_PATH.parent / 'data' or type(restore) is not bool:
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
            sequence.extend([(pub.images, names['old']), (pub.meta, names['old_manifest'])])
        parked = set() if vault is None else set(os.listdir(vault))
        if parked != {name for _, name in sequence[:len(parked)]}:
            raise ValueError('Unexpected retained inventory')
        records, unchanged = activation._verify_pools(
            pub, load(root_json), changed, retained_at=dict.fromkeys(parked, vault))
        token = activation._evidence_token(batch_id, digest, summary, records, unchanged)
        prefix = '.quota-config-' + batch_id
        receipts = [activation._optional(parent, prefix + suffix, 64)
                    for suffix in ('.begin', '.applied', '.reverse', '.restored')]
        if receipts != [token, token, None, None]:
            raise ValueError('Committed forward configuration required')
        files = []
        for path in (activation.ENV_PATH, activation.POLICY_PATH):
            fd = _POLICY.protected_parent(path)
            stack.callback(os.close, fd)
            files.append((fd, path.name))
        if activation._pair(files) != (plan.new_env, plan.new_policy):
            raise ValueError('Live configuration drift')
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
        return 'originals_returned_fenced' if restore else 'originals_retained_fenced'
