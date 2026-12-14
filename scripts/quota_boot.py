"""Read-only mount checks after broker recovery, before allowing writers."""
import os

from account_quota_journal import BatchJournal
from assess_account_quota import existing_lock
import quota_config_activation as activation
from quota_config_plan import _POLICY
from quota_config_snapshot import recover, _read
from quota_cutover_plan import load, validate_cutover
from shared_account_storage import SharedAccountStorage, directory


def _check_mounts(engine, expected):
    base = engine.base
    for name in ('account-meta', 'account-images', 'accounts', 'projects'):
        directory(base / name)
    if set(os.listdir(base / 'account-meta')) != {key + '.json' for key in expected} | {'.writer.lock'}:
        raise ValueError('Unexpected account metadata')
    ready, bindings = engine._boot_inventory()
    if {data['owner']: data for data in ready} != expected:
        raise ValueError('Restored account inventory drift')
    for name, keys in (('accounts', expected), ('projects', bindings)):
        for path in (base / name).iterdir():
            if path.name not in keys and (path.is_symlink() or not path.is_dir()
                                          or os.path.ismount(path) or any(path.iterdir())):
                raise ValueError('Unexpected storage target')
    for data in ready:
        pool = engine.verify_pool(data)
        for project, binding in data['projects'].items():
            engine.verify_binding(pool / project, base / 'projects' / project, binding['uid'])


def verify_boot(base, batch, direction, evidence, digest, saved, root, db):
    if base != activation.ENV_PATH.parent / 'data' or direction not in ('apply', 'rollback'):
        raise ValueError('Invalid recovery target')
    plan = recover(evidence, batch, digest)
    validate_cutover(plan, root, db)
    reverse = direction == 'rollback'
    expected = {r['owner']: r['manifest'] for r in load(root)['owners'] if 'manifest' in r}
    changed = {r['owner']: r for r in load(db)['owners'] if r['kind'] == 'allocated'}
    if not changed:
        raise ValueError('Published batch required')
    for record in load(saved, BatchJournal.LIMIT)['records']:
        owner = record['owner']
        activation._require_phase(record, changed.pop(owner), 'rolled_back' if reverse else 'published')
        if reverse:
            expected[owner].update(generation=record['old_generation'], quota_mib=record['source_mib'])
    if changed:
        raise ValueError('Missing batch member')
    settings = (plan.old_env, plan.old_policy) if reverse else (plan.new_env, plan.new_policy)
    with existing_lock(base / 'account-meta' / '.writer.lock'):
        for path, content in zip((activation.ENV_PATH, activation.POLICY_PATH), settings):
            fd = _POLICY.protected_parent(path)
            try:
                if _read(fd, path.name, activation.MAX_BYTES) != content:
                    raise ValueError('Configuration drift after boot')
            finally:
                os.close(fd)
        _check_mounts(SharedAccountStorage(base), expected)
