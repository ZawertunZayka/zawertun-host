#!/usr/bin/env python3
"""Render the root broker's nonsecret policy without sourcing the platform .env."""
import argparse
import os
import pathlib
import re
import shlex
import stat
import tempfile
from storage_policy import DISK_DEFAULTS, disk_policy

MAX_ENV_BYTES = 1024 * 1024
KEYS = ('STORAGE_MODE', 'USER_STORAGE_MB', 'MAX_PROJECTS', *DISK_DEFAULTS)
DEFAULTS = {'STORAGE_MODE': 'project', 'USER_STORAGE_MB': '1200', 'MAX_PROJECTS': '1', **DISK_DEFAULTS}


def parse_policy(text):
    """Pure parser: unrelated values (including credentials) are never evaluated."""
    if not isinstance(text, str) or len(text.encode('utf-8')) > MAX_ENV_BYTES or '\x00' in text:
        raise ValueError('Invalid bounded storage policy configuration')
    settings = dict(DEFAULTS)
    seen = set()
    for line in text.splitlines():
        match = re.match(r'^\s*(?:export\s+)?(STORAGE_MODE|USER_STORAGE_MB|MAX_PROJECTS|PLATFORM_STORAGE_MB|HOST_DISK_RESERVE_MB)\b(.*)$', line)
        if not match:
            continue
        key, remainder = match.groups()
        if key in seen or not re.match(r'^\s*=', remainder):
            raise ValueError('Duplicate or malformed storage policy setting')
        seen.add(key)
        try:
            values = shlex.split(remainder.split('=', 1)[1], comments=True, posix=True)
        except ValueError:
            raise ValueError('Invalid quoted storage policy setting') from None
        if len(values) != 1 or not values[0]:
            raise ValueError('Storage policy settings must have one explicit value')
        settings[key] = values[0]
    mode = settings['STORAGE_MODE']
    if mode not in {'project', 'account'}:
        raise ValueError('Invalid storage mode')
    for key in ('USER_STORAGE_MB', 'MAX_PROJECTS'):
        if not re.fullmatch(r'0|[1-9][0-9]{0,5}', settings[key]):
            raise ValueError('Storage policy limits must be decimal integers')
    quota, projects = int(settings['USER_STORAGE_MB']), int(settings['MAX_PROJECTS'])
    quota_maximum, projects_minimum = (4096, 1) if mode == 'account' else (122880, 0)
    if not 64 <= quota <= quota_maximum or not projects_minimum <= projects <= 100:
        raise ValueError('Storage policy limits are outside their supported range')
    physical = disk_policy(settings)
    if quota > physical['PLATFORM_STORAGE_MB']:
        raise ValueError('Account quota exceeds platform disk budget')
    return {key: settings[key] for key in KEYS}


def render_policy(settings):
    return ''.join(f'{key}={settings[key]}\n' for key in KEYS).encode('ascii')


def canonical_path(path):
    path = pathlib.Path(path)
    if not path.is_absolute() or path.absolute() != path.resolve():
        raise ValueError('Storage policy paths must be canonical and contain no symlinks')
    return path


def private_regular(info):
    return (stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
            and stat.S_IMODE(info.st_mode) == 0o600)


def protected_parent(path):
    parent = canonical_path(path.parent)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    descriptor = os.open('/', flags)
    try:
        parts = parent.parts[1:]
        for index, part in enumerate(parts):
            child = os.open(part, flags, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child
            info = os.fstat(descriptor)
            # A root-owned sticky /tmp ancestor is safe for root's private
            # mktemp directory; the immediate parent may never be writable.
            sticky_ancestor = index < len(parts) - 1 and info.st_mode & stat.S_ISVTX
            if info.st_uid != 0 or info.st_mode & 0o022 and not sticky_ancestor:
                raise ValueError('Storage policy ancestors must be protected and root owned')
        return descriptor
    except BaseException:
        os.close(descriptor)
        raise


def read_environment(path):
    path = canonical_path(path)
    parent = protected_parent(path)
    try:
        descriptor = os.open(path.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
        try:
            info = os.fstat(descriptor)
            if not private_regular(info) or info.st_size > MAX_ENV_BYTES:
                raise ValueError('Platform environment must be a bounded root-owned regular file with mode 0600')
            with os.fdopen(descriptor, 'rb', closefd=False) as source:
                data = source.read(MAX_ENV_BYTES + 1)
            if len(data) > MAX_ENV_BYTES:
                raise ValueError('Platform environment exceeds its size limit')
            return data.decode('utf-8')
        finally:
            os.close(descriptor)
    finally:
        os.close(parent)


def write_policy(path, data):
    path = canonical_path(path)
    parent = protected_parent(path)
    temporary = None
    try:
        try:
            previous = os.stat(path.name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            if not private_regular(previous):
                raise ValueError('Existing storage policy must be a private root-owned regular file')
        descriptor, temporary = tempfile.mkstemp(prefix='.storage-policy-', dir=path.parent)
        with os.fdopen(descriptor, 'wb') as destination:
            os.fchmod(destination.fileno(), 0o600)
            destination.write(data)
            destination.flush()
            os.fsync(destination.fileno())
        os.replace(temporary, path)
        temporary = None
        os.fsync(parent)
    finally:
        if temporary is not None:
            os.unlink(temporary)
        os.close(parent)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--env', type=pathlib.Path, default=pathlib.Path('/opt/zawertun-host/.env'))
    parser.add_argument('--output', type=pathlib.Path, default=pathlib.Path('/etc/zawertun-storage-policy.env'))
    args = parser.parse_args()
    if os.geteuid() != 0:
        parser.exit(1, 'Storage policy configuration requires root.\n')
    try:
        settings = parse_policy(read_environment(args.env))
        write_policy(args.output, render_policy(settings))
    except (OSError, ValueError, UnicodeError):
        # Never echo .env values or exceptions containing credential material.
        parser.exit(1, 'Storage policy configuration rejected; check ownership, paths and supported limits.\n')


if __name__ == '__main__':
    main()
