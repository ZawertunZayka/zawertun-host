#!/usr/bin/env python3
"""Stage trusted PostgreSQL binaries before maintenance. Never copy a running container."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tarfile

from quota_config_plan import _POLICY
from quota_config_snapshot import _write

IMAGE = 'postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
VOLUME = Path('/var/lib/docker/volumes/zawertun_postgres/_data')
DATA = '/var/lib/postgresql/data'
KIT = Path(__file__).resolve().parents[1]
ROOT = KIT / 'pg-root'


def checked_dir(path):
    fd = _POLICY.protected_parent(path / 'check')
    if stat.S_IMODE(os.fstat(fd).st_mode) != 0o700:
        os.close(fd)
        raise ValueError('Private directory required')
    return fd


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def inventory(root):
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise ValueError('Untrusted binary root')
    h = hashlib.sha256()
    for path in sorted(root.rglob('*')):
        info = path.lstat()
        if info.st_uid != 0 or (not stat.S_ISLNK(info.st_mode) and info.st_mode & 0o022):
            raise ValueError('Untrusted binary tree')
        if stat.S_ISLNK(info.st_mode):
            value = os.readlink(path)
        elif stat.S_ISREG(info.st_mode):
            value = sha(path)
        elif stat.S_ISDIR(info.st_mode):
            value = None
        else:
            raise ValueError('Unexpected file type')
        h.update(json.dumps([str(path.relative_to(root)), info.st_mode, value]).encode())
    return h.hexdigest()


def extract(stream, root):
    # No entrypoint, cluster contents, service settings, devices or credentials.
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        for member in archive:
            if not (member.name.startswith(('usr/local/', 'usr/lib/', 'lib/', 'usr/share/icu/', 'usr/share/zoneinfo/'))
                    or member.name in ('etc/passwd', 'etc/group', 'bin/sh', 'bin/busybox')):
                continue
            if member.issym() and member.linkname.startswith('/'):
                continue
            if not (member.isfile() or member.isdir() or member.issym() or
                    (member.islnk() and member.linkname.startswith('usr/share/zoneinfo/'))):
                raise ValueError('Unsupported image entry')
            archive.extract(member, root, filter='data')
    for name in ('dev', 'proc', 'sys', 'run', 'tmp', 'run/pg', 'var/tmp', 'root', DATA[1:]):
        (root / name).mkdir(exist_ok=True, parents=True)
    # The outer kit remains private. The service runs as UID 70 inside this root.
    for path in (root, *root.rglob('*')):
        if path.is_symlink():
            continue
        if path.is_dir():
            path.chmod(0o755)
        elif path.is_file():
            path.chmod(0o755 if path.stat().st_mode & 0o111 else 0o644)
    (root / 'root').chmod(0o750)
    if not (root / 'bin/sh').is_symlink():
        (root / 'bin/sh').symlink_to('busybox')
    for name in ('gosu', 'postgres', 'initdb', 'psql', 'pg_controldata'):
        app = root / 'usr/local/bin' / name
        if not app.is_file() or app.is_symlink() or not os.access(app, os.X_OK):
            raise ValueError('Missing PostgreSQL program')


def docker(*args):
    return subprocess.run(['/usr/bin/docker', *args], capture_output=True, check=True, timeout=60).stdout.strip()


def stage():
    if os.geteuid() or shutil.disk_usage(KIT).free < 6*1024**3:
        raise ValueError('Root and disk reserve required')
    os.umask(0o077)
    if sys.version_info < (3, 12):
        raise ValueError('Ubuntu kit requires Python 3.12 or later')
    for path in (KIT / 'client.mjs', KIT / 'schema.sql', KIT / 'scripts', *list((KIT / 'scripts').glob('*.py'))):
        info = path.lstat()
        if info.st_uid != 0 or info.st_mode & 0o022 or stat.S_ISLNK(info.st_mode):
            raise ValueError('Unprotected kit')
    fd = checked_dir(KIT)
    try:
        # Only non-secret image and volume facts are inspected.
        pinned = IMAGE.split('@')[1]
        image = docker('inspect', '--format', '{{.Image}}', 'zh-postgres').decode()
        source = docker('inspect', '--format', '{{range .Mounts}}{{if eq .Destination "' + DATA +
                        '"}}{{.Source}}{{end}}{{end}}', 'zh-postgres').decode()
        if image != pinned or source != str(VOLUME):
            raise ValueError('Unexpected installation')
        system_id = docker('exec', 'zh-postgres', 'psql', '-XAt', '-U', 'zawertun', '-d', 'zawertun',
                           '-c', 'select system_identifier from pg_control_system()')
        if not system_id.isdigit():
            raise ValueError('Cluster identity unavailable')
        ROOT.mkdir(mode=0o700)
        container = docker('create', '--pull=never', '--network=none', '--read-only',
                           '--tmpfs', DATA, '--entrypoint=/bin/true', IMAGE).decode()
        if len(container) != 64 or not all(c in '0123456789abcdef' for c in container):
            raise ValueError('Unidentified temporary container')
        try:
            with subprocess.Popen(['/usr/bin/docker', 'export', container], stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL) as proc:
                try:
                    extract(proc.stdout, ROOT)
                    while proc.stdout.read(1024**2):
                        pass
                    if proc.wait(timeout=60):
                        raise ValueError('Image export failed')
                finally:
                    proc.stdout.close()
        finally:
            docker('rm', container)
        manifest = dict(image=image, root=inventory(ROOT), client=sha(KIT / 'client.mjs'),
                        cluster=system_id.decode())
        data = json.dumps(manifest, sort_keys=True).encode()
        _write(fd, 'pg-kit.json', data)
        os.fsync(fd)
        return hashlib.sha256(data).hexdigest()
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        print(stage())
    except (ValueError, OSError, subprocess.SubprocessError, tarfile.TarError):
        sys.exit('Staging refused. Check the pinned image and private staging directory.')
