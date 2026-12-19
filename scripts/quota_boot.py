"""Read-only mount checks after broker recovery, before allowing writers."""
import os

from account_quota_journal import BatchJournal
from assess_account_quota import existing_lock
import quota_config_activation as activation
from quota_config_plan import _POLICY
from quota_config_snapshot import recover, _read
from quota_cutover_plan import load, validate_cutover
from shared_account_storage import SharedAccountStorage, directory, MIB
from storage import routing_digest
from quota_preflight import broker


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


def check_broker(status, policy, expected):
    if (not isinstance(status, dict) or status.get('ok') is not True or status.get('maintenance')
            or status.get('storage_mode') != 'account'):
        raise ValueError('Broker unavailable')
    limits = {
        'account_quota_mb': int(policy['USER_STORAGE_MB']),
        'max_projects': int(policy['MAX_PROJECTS']),
        'active_storage_limit': int(policy['PLATFORM_STORAGE_MB']) * MIB,
        'disk_free_reserve': int(policy['HOST_DISK_RESERVE_MB']) * MIB,
        'active_storage_reserved': sum(row['quota_mib'] for row in expected.values()) * MIB,
    }
    if any(type(status.get(key)) is not int or status[key] != value for key, value in limits.items()):
        raise ValueError('Effective broker limits or reservations differ')
    if type(status.get('disk_free')) is not int or status['disk_free'] < limits['disk_free_reserve']:
        raise ValueError('Host free space below reserve')
    bindings = {project: owner for owner, row in expected.items() for project in row['projects']}
    if status.get('account_pool_ids') != sorted(expected) or status.get('routing_sha256') != routing_digest(bindings):
        raise ValueError('Broker pool or routing inventory drift')


def verify_boot(base, batch, direction, evidence, digest, saved, root, db, *, live=False, required_bindings=None):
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
    verify_mounted_inventory(base, settings, expected, live=live, required_bindings=required_bindings)


def verify_runtime_bindings(expected, required):
    """Only restore runtimes whose approved owner and UID match the checked pool."""
    for project, (owner, uid) in required.items():
        data = expected.get(owner)
        if data is None or data['projects'].get(project) != {'state': 'ready', 'uid': uid}:
            raise ValueError('Runtime storage binding mismatch')


def verify_mounted_inventory(base, settings, expected, *, live, required_bindings=None):
    if base != activation.ENV_PATH.parent / 'data':
        raise ValueError('Unexpected mounted inventory root')
    if required_bindings is not None:
        verify_runtime_bindings(expected, required_bindings)
    with existing_lock(base / 'account-meta' / '.writer.lock'):
        for path, content in zip((activation.ENV_PATH, activation.POLICY_PATH), settings):
            fd = _POLICY.protected_parent(path)
            try:
                if _read(fd, path.name, activation.MAX_BYTES) != content:
                    raise ValueError('Configuration drift after boot')
            finally:
                os.close(fd)
        _check_mounts(SharedAccountStorage(base), expected)

    # Never wait for the broker's lifecycle lock while holding the writer lock.
    if live:
        check_broker(broker('quota-status'), _POLICY.parse_policy(settings[1].decode()), expected)
