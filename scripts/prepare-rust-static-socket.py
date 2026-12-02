#!/usr/bin/env python3
"""Remove only a verified stale socket in the root-owned private runtime dir."""
import os
import pathlib
import socket
import stat


def prepare(directory, uid):
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != uid or info.st_mode & 0o077:
        raise RuntimeError('Static socket directory must be private and owner-controlled')
    path = directory / 'static.sock'
    try:
        original = path.lstat()
    except FileNotFoundError:
        return
    if not stat.S_ISSOCK(original.st_mode) or original.st_uid != uid:
        raise RuntimeError('Refusing to replace non-socket or unowned file')
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
        probe.settimeout(1)
        try:
            probe.connect(str(path))
        except ConnectionRefusedError:
            pass
        except OSError as error:
            raise RuntimeError('Could not establish whether the socket is active') from error
        else:
            raise RuntimeError('Static socket is already active')
    current = path.lstat()
    if not stat.S_ISSOCK(current.st_mode) or (current.st_dev, current.st_ino) != (original.st_dev, original.st_ino):
        raise RuntimeError('Static socket changed during inspection')
    path.unlink()


if __name__ == '__main__':
    if os.geteuid() != 0:
        raise SystemExit('Run only as root from the static service unit')
    prepare(pathlib.Path('/run/zawertun-static'), 0)
