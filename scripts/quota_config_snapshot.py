"""Private, immutable configuration snapshots for offline quota migration.

Call under the maintenance locks. The caller must persist the returned digest
in its independent migration record. Never place snapshots in a project tree.
"""
import contextlib
import hashlib
import os
import pathlib
import stat

from account_quota_journal import identity, private_file
from quota_config_plan import MAX_BYTES, _POLICY, plan_quota_config

FILES = ('old_env', 'old_policy', 'new_env', 'new_policy')


@contextlib.contextmanager
def _directory(root, transaction, create):
    if os.geteuid() != 0:
        raise PermissionError('Root required')
    identity(transaction)
    name = 'quota-' + transaction
    parent = _POLICY.protected_parent(pathlib.Path(root) / name)
    try:
        if stat.S_IMODE(os.fstat(parent).st_mode) != 0o700:
            raise ValueError('Private snapshot root required')
        if create:
            os.mkdir(name, 0o700, dir_fd=parent)
            os.fsync(parent)
        fd = os.open(name, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
        try:
            info = os.fstat(fd)
            if info.st_uid != 0 or stat.S_IMODE(info.st_mode) != 0o700:
                raise ValueError('Unsafe snapshot directory')
            yield fd
        finally:
            os.close(fd)
    finally:
        os.close(parent)


def _read(fd, name, maximum):
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    with os.fdopen(os.open(name, flags, dir_fd=fd), 'rb') as stream:
        info = os.fstat(stream.fileno())
        private_file(info)
        if info.st_size > maximum:
            raise ValueError('Snapshot exceeds size limit')
        raw = stream.read(maximum + 1)
        after = os.fstat(stream.fileno())
        private_file(after)
        if len(raw) != info.st_size or info.st_ctime_ns != after.st_ctime_ns:
            raise ValueError('Snapshot changed during read')
        return raw


def _write(fd, name, raw):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
    with os.fdopen(os.open(name, flags, 0o600, dir_fd=fd), 'wb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())


def _digest(transaction, plan):
    fields = ['quota-config-v1', transaction] + [getattr(plan, key + '_sha256') for key in FILES]
    return hashlib.sha256('\n'.join(fields).encode('ascii')).hexdigest()


def capture(root, transaction, env_path, policy_path, expected_env_sha256, expected_policy_sha256):
    """Create once. A partial write stays private and cannot be reused."""
    if os.geteuid() != 0:
        raise PermissionError('Root required')
    identity(transaction)
    try:
        env, policy = (_POLICY.read_environment(pathlib.Path(path)).encode('utf-8')
                       for path in (env_path, policy_path))
    except UnicodeError:
        raise ValueError('Invalid configuration encoding') from None
    plan = plan_quota_config(env, policy)
    if (plan.old_env_sha256, plan.old_policy_sha256) != (expected_env_sha256, expected_policy_sha256):
        raise ValueError('Stale configuration')
    digest = _digest(transaction, plan)
    with _directory(root, transaction, True) as fd:
        for name in FILES:
            _write(fd, name, getattr(plan, name))
        os.fsync(fd)
        _write(fd, 'complete', digest.encode('ascii'))
        os.fsync(fd)
    recover(root, transaction, digest)
    return digest


def recover(root, transaction, expected_digest):
    """Reconstruct and verify both byte pairs without modifying live files."""
    with _directory(root, transaction, False) as fd:
        if set(os.listdir(fd)) != {*FILES, 'complete'}:
            raise ValueError('Incomplete or unexpected snapshot inventory')
        plan = plan_quota_config(_read(fd, 'old_env', MAX_BYTES), _read(fd, 'old_policy', MAX_BYTES))
        digest = _digest(transaction, plan)
        if digest != expected_digest or _read(fd, 'complete', 64) != digest.encode('ascii'):
            raise ValueError('Snapshot identity mismatch')
        for name in ('new_env', 'new_policy'):
            if _read(fd, name, MAX_BYTES) != getattr(plan, name):
                raise ValueError('Unexpected staged configuration')
        return plan
