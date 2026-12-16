#!/usr/bin/env python3
"""Preserve a locally installed, static Ubuntu broker unit across offline maintenance."""
import argparse
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess

from account_quota_journal import PENDING, TEMPORARY
from quota_config_plan import _POLICY

UNIT = 'zawertun-storage.service'
SAVED = '.zawertun-storage.quota-unit'
SYSTEM = Path('/etc/systemd/system')
DATA = Path('/opt/zawertun-host/data')
DOCKER = ('docker.service', 'docker.socket')


def _entry(fd, name):
    try:
        info = os.stat(name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return None
    if info.st_uid != os.geteuid() or info.st_nlink != 1:
        raise ValueError('Unsafe unit owner or link count')
    if stat.S_ISLNK(info.st_mode) and os.readlink(name, dir_fd=fd) == '/dev/null':
        return 'mask'
    if (not stat.S_ISREG(info.st_mode) or info.st_mode & 0o7022
            or not 0 < info.st_size <= 65536):
        raise ValueError('Unexpected unit type or permissions')
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK
    with os.fdopen(os.open(name, flags, dir_fd=fd), 'rb') as stream:
        raw = stream.read(65537)
        after = os.fstat(stream.fileno())
        if (len(raw) != info.st_size or not os.path.samestat(info, after)
                or after.st_ctime_ns != info.st_ctime_ns):
            raise ValueError('Unit changed during read')
        return hashlib.sha256(raw).hexdigest()


def inspect(fd):
    unit, saved = _entry(fd, UNIT), _entry(fd, SAVED)
    if unit == 'mask' and saved not in (None, 'mask'):
        return 'masked', saved
    if unit not in (None, 'mask') and saved in (None, 'mask'):
        return ('prepared' if saved else 'original'), unit
    raise ValueError('Missing or ambiguous unit')


def _exchange(fd):
    # RENAME_EXCHANGE keeps both directory entries across a crash.
    rename = ctypes.CDLL(None, use_errno=True).renameat2
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(fd, UNIT.encode(), fd, SAVED.encode(), 2):
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error))
    os.fsync(fd)


def transition(fd, action, approved):
    state, digest = inspect(fd)
    if action not in ('mask', 'restore') or digest != approved:
        raise ValueError('Unapproved unit')
    if action == 'mask' and state == 'original':
        os.symlink('/dev/null', SAVED, dir_fd=fd)
        os.fsync(fd)
        state = 'prepared'
    if (action, state) in (('mask', 'prepared'), ('restore', 'masked')):
        if inspect(fd) != (state, approved):
            raise ValueError('Unit changed before exchange')
        _exchange(fd)
    if action == 'restore' and inspect(fd) == ('prepared', approved):
        os.unlink(SAVED, dir_fd=fd)  # Only the verified /dev/null symlink.
    os.fsync(fd)
    expected = 'masked' if action == 'mask' else 'original'
    if inspect(fd) != (expected, approved):
        raise ValueError('Unexpected exchange result')


def _show(unit):
    result = subprocess.run(['/usr/bin/systemctl', 'show', '-p', 'ActiveState', '-p', 'LoadState',
                             '-p', 'UnitFileState', '-p', 'Job', '-p', 'DropInPaths', unit],
                            capture_output=True, timeout=10, check=True, text=True)
    return dict(line.split('=', 1) for line in result.stdout.splitlines())


def _offline():
    for unit in DOCKER:
        status = _show(unit)
        if any(status.get(k) != v for k, v in (
                ('ActiveState', 'inactive'), ('Job', ''), ('LoadState', 'masked'), ('UnitFileState', 'masked'))):
            raise ValueError('Docker must stay masked')
    service = _show(UNIT)
    if (service.get('ActiveState') != 'inactive' or service.get('Job') != ''
            or service.get('DropInPaths') != ''):
        raise ValueError('Broker busy or customized')
    pair = service.get('LoadState'), service.get('UnitFileState')
    if pair not in (('loaded', 'static'), ('masked', 'masked')):
        raise ValueError('Unexpected broker unit')
    return pair[0]


def run(action, approved=None):
    if os.geteuid() != 0:
        raise PermissionError('Root required')
    fd = _POLICY.protected_parent(SYSTEM / UNIT)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if action != 'inspect':
            _offline()
            if action == 'restore':
                data = _POLICY.protected_parent(DATA / PENDING)
                try:
                    if {PENDING, TEMPORARY}.intersection(os.listdir(data)):
                        raise ValueError('Migration still pending')
                finally:
                    os.close(data)
            transition(fd, action, approved)
            subprocess.run(['/usr/bin/systemctl', 'daemon-reload'], capture_output=True,
                           timeout=45, check=True)
            if _offline() != ('masked' if action == 'mask' else 'loaded'):
                raise ValueError('Unexpected systemd state after reload')
        state, digest = inspect(fd)
        return {'file_state': state, 'unit_sha256': digest, 'services_started': False}
    finally:
        os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=('inspect', 'mask', 'restore'))
    parser.add_argument('--unit-sha256')
    args = parser.parse_args()
    try:
        print(json.dumps(run(args.action, args.unit_sha256)))
    except (OSError, ValueError, subprocess.SubprocessError):
        parser.exit(1, 'Unit operation refused or incomplete. Check the original file and systemd state.\n')
