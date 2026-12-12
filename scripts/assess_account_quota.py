#!/usr/bin/env python3
"""Offline read-only quota prerequisites; never resizes, copies or approves migration.

Requires existing service lock and restored mounts. A successful assessment is
not evidence that ext4 can shrink: inode layout and filesystem overhead need a
verified offline copy experiment, a new generation and durable rollback.
"""
import argparse
import contextlib
import fcntl
import stat
import json
import os
import shutil
import subprocess
from shared_account_storage import SharedAccountStorage, PoolRecoveryRequired, identity, regular, directory, MIB
from migrate_shared_account import require_offline


@contextlib.contextmanager
def existing_lock(path):
    """Lock an existing private file through protected root-owned ancestors."""
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    parent = os.open('/', flags)
    descriptor = None
    try:
        for index, part in enumerate(path.parent.parts[1:]):
            child = os.open(part, flags, dir_fd=parent)
            os.close(parent)
            parent = child
            info = os.fstat(parent)
            sticky_ancestor = index < len(path.parent.parts[1:]) - 1 and info.st_mode & stat.S_ISVTX
            if info.st_uid != 0 or info.st_mode & 0o022 and not sticky_ancestor:
                raise PoolRecoveryRequired('Unprotected assessment ancestor')
        descriptor = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600:
            raise PoolRecoveryRequired('Existing private lock required')
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        if descriptor is not None:
            os.close(descriptor)
        os.close(parent)


def require_static_offline():
    result = subprocess.run(['systemctl', 'is-active', 'zawertun-static.service'],
                            capture_output=True, text=True, timeout=10)
    if result.returncode not in (3, 4) or result.stdout.strip() not in ('inactive', 'failed', 'unknown'):
        raise PoolRecoveryRequired('Stop native static reader before assessment')


def assess(engine, owner, target_mib=512):
    identity(owner)
    if type(target_mib) is not int or not 64 <= target_mib <= 4096:
        raise ValueError('Target must be 64..4096 MiB')
    require_offline()
    require_static_offline()
    directory(engine.base)
    # Never use engine.locked/service_lock: those can initialize files.
    with existing_lock(engine.base / '.storage-service.lock'), existing_lock(engine.base / 'account-meta' / '.writer.lock'):
        pending = engine.base / '.account-migration.pending'
        frozen = engine.base / 'account-meta' / ('.freeze-' + owner)
        if any(path.exists() or path.is_symlink() for path in (pending, frozen)):
            raise PoolRecoveryRequired('Finish pending migration or freeze recovery first')
        data = engine.read(owner)
        if target_mib >= data['quota_mib']:
            raise ValueError('Assessment requires a smaller target')
        pool = engine.verify_pool(data)
        for project, binding in data['projects'].items():
            engine.verify_binding(pool / project, engine.base / 'projects' / project, binding['uid'])
        usage = os.statvfs(pool)
        fields = (usage.f_blocks, usage.f_bfree, usage.f_bavail, usage.f_frsize,
                  usage.f_files, usage.f_ffree, usage.f_favail)
        if any(type(value) is not int or value < 0 for value in fields) or not usage.f_frsize or usage.f_bfree > usage.f_blocks or usage.f_ffree > usage.f_files or usage.f_favail > usage.f_files:
            raise PoolRecoveryRequired('Invalid filesystem usage')
        used = (usage.f_blocks - usage.f_bfree) * usage.f_frsize
        target = target_mib * MIB
        if used >= target:
            raise PoolRecoveryRequired('Allocated filesystem bytes do not fit below target')
        source = regular(engine.image(owner)).st_size
        # Conservative additional space: independent full backup + full staging
        # clone, before shrinking. Existing original remains untouched.
        needed = 2 * source + engine.reserve
        available = shutil.disk_usage(engine.base).free
        if available < needed:
            raise PoolRecoveryRequired('Insufficient backup, staging and reserve space')
        return {'assessment_only': True, 'ready_for_migration': False,
                'source_mib': data['quota_mib'], 'target_mib': target_mib,
                'allocated_filesystem_bytes': used, 'used_inodes': usage.f_files - usage.f_ffree,
                'target_inode_capacity_verified': False, 'project_count': len(data['projects']),
                'additional_backup_staging_reserve_bytes': needed,
                'host_free_bytes': available, 'host_reserve_bytes': engine.reserve,
                'requirements': ['Verified independent backup and full offline copy',
                                 'Check all host consumers and mount namespaces are quiescent',
                                 'Clean e2fsck and real resize2fs trial on copy; no inode-number guarantee',
                                 'Verify all project trees, attributes and hardlink topology',
                                 'Publish fresh generation only with durable rollback; keep original']}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', required=True)
    parser.add_argument('--owner', required=True)
    parser.add_argument('--target-mib', type=int, default=512)
    parser.add_argument('--host-reserve-mib', type=int, default=5120,
                        help='Match the installed root policy; minimum 5120 MiB')
    parser.add_argument('--offline-maintenance-approved', action='store_true')
    args = parser.parse_args()
    if not args.offline_maintenance_approved:
        parser.error('Explicit --offline-maintenance-approved required')
    try:
        if not 5120 <= args.host_reserve_mib <= 1048576:
            raise ValueError('Invalid host reserve')
        result = assess(SharedAccountStorage(args.base, free_reserve_mib=args.host_reserve_mib),
                        args.owner, args.target_mib)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Assessment refused; keep maintenance mode and inspect prerequisites privately.\n')
    print(json.dumps(result))


if __name__ == '__main__':
    main()
