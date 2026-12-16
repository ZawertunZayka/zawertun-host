"""One private PostgreSQL process and a separate unprivileged SQL client."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import stat
import re
import subprocess
import tempfile
import time
import uuid

from quota_config_snapshot import _read
from quota_pg_stage import DATA, IMAGE, KIT, ROOT, checked_dir, inventory, sha

BIN = '/usr/local/bin/'
PROPERTIES = ('PrivateNetwork=yes', 'PrivateDevices=yes', 'ProtectSystem=strict',
              'ProtectHome=yes', 'NoNewPrivileges=yes', 'ProtectKernelTunables=yes',
              'ProtectKernelModules=yes', 'ProtectControlGroups=yes', 'RestrictSUIDSGID=yes',
              'RestrictRealtime=yes', 'TasksMax=48', 'MemoryMax=384M', 'MemorySwapMax=0',
              'CPUQuota=50%', 'UMask=0077', 'RuntimeMaxSec=180', 'TimeoutStopSec=45',
              'RestrictAddressFamilies=AF_UNIX', 'StandardError=null')


def verify_kit(digest):
    if os.geteuid() != 0:
        raise PermissionError('Root required')
    parent = checked_dir(KIT)
    try:
        raw = _read(parent, 'pg-kit.json', 4096)
    finally:
        os.close(parent)
    manifest = json.loads(raw)
    if (hashlib.sha256(raw).hexdigest() != digest or manifest['image'] != IMAGE.split('@')[1]
            or manifest['root'] != inventory(ROOT) or manifest['client'] != sha(KIT / 'client.mjs')):
        raise ValueError('Unapproved binaries')
    return manifest['cluster']


def command(extra, argv, *, service=None):
    cmd = ['/usr/bin/systemd-run', '--quiet', '--collect', '--service-type=exec']
    if service:
        cmd.extend(['--unit', service, '-p', 'KillSignal=SIGINT', '-p', 'KillMode=mixed',
                    '-p', 'StandardOutput=null'])
    else:
        cmd.extend(['--pipe', '--wait'])
    for prop in (*PROPERTIES, *extra):
        cmd.extend(['-p', prop])
    return [*cmd, '--', *argv]


def postgres(data, sockets, args, *, service=None, payload=b'', readonly=False):
    # gosu comes from the pinned PostgreSQL image. It drops UID, GID and
    # supplementary groups before executing any database program.
    props = [f'RootDirectory={ROOT}', 'CapabilityBoundingSet=CAP_SETUID CAP_SETGID',
             ('BindReadOnlyPaths=' if readonly else 'BindPaths=') + f'{data}:{DATA}', f'BindPaths={sockets}:/run/pg',
             'PrivateTmp=yes', 'Environment=PATH=/usr/local/bin:/usr/bin:/bin',
             'Environment=LC_ALL=C']
    argv = [BIN+'gosu', '70:70', BIN+args[0], *args[1:]]
    return subprocess.run(command(props, argv, service=service), input=payload, capture_output=True,
                          timeout=200, check=True).stdout


def execute(sockets, db, action, raw, summary=None):
    if db not in ('postgres', 'zawertun') or action not in (
            'prepare', 'verify-source', 'apply', 'verify-apply', 'rollback', 'verify-rollback'):
        raise ValueError('Invalid quota SQL request')
    if not raw or len(raw)>32*1024**2:
        raise ValueError('Invalid plan size')
    args = ['/usr/bin/node', '/run/quota-client.mjs', action, hashlib.sha256(raw).hexdigest()]
    if summary is not None:
        args.append(hashlib.sha256(summary).hexdigest())
    props = ['DynamicUser=yes', 'CapabilityBoundingSet=', 'PrivateTmp=yes',
             'Environment=PGHOST=/run/pg PGDATABASE='+db+' PGUSER=zawertun',
             f'BindReadOnlyPaths={sockets}:/run/pg {KIT}/client.mjs:/run/quota-client.mjs',
             'InaccessiblePaths=/opt /var/lib/docker']
    return subprocess.run(command(props,args), input=raw, capture_output=True,
                          timeout=200, check=True).stdout


def check_cluster(data, sockets, expected=None):
    if data.resolve() != data or os.path.ismount(data) or os.path.lexists(data / 'postmaster.pid'):
        raise ValueError('Unsafe or busy cluster')
    info = data.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != 70 or info.st_gid != 70
            or stat.S_IMODE(info.st_mode) != 0o700 or any(sockets.iterdir())
            or any(os.path.lexists(data / key) for key in ('standby.signal','recovery.signal','backup_label'))
            or any((data / key).is_symlink() for key in ('PG_VERSION','pg_tblspc','pg_wal','global'))
            or (data / 'PG_VERSION').read_bytes() != b'17\n'
            or any((data/'pg_tblspc').iterdir())):
        raise ValueError('Unexpected cluster layout')
    state = postgres(data, sockets, ['pg_controldata', DATA], readonly=True)
    identifier = re.findall(rb'^Database system identifier:\s*([0-9]+)$', state, re.M)
    if (len(identifier) != 1 or not re.search(rb'^Database cluster state:\s*shut down$', state, re.M)
            or expected is not None and identifier[0].decode() != expected):
        raise ValueError('Unexpected cluster identity or unclean shutdown')
    return identifier[0].decode()


@contextlib.contextmanager
def cluster(data, sockets, *, expected=None):
    cluster_id = check_cluster(data, sockets, expected)
    unit = 'zh-quota-pg-' + uuid.uuid4().hex + '.service'
    if os.path.lexists(data / 'postmaster.pid') or any(sockets.iterdir()):
        raise ValueError('Busy data or socket directory')
    args = ['postgres', '-D', DATA, '-k', '/run/pg', '-c', 'listen_addresses=',
            '-c', 'unix_socket_permissions=0777', '-c', 'shared_buffers=32MB',
            '-c', 'max_connections=10', '-c', 'log_statement=none',
            '-c', 'log_min_error_statement=panic', '-c', 'logging_collector=off',
            '-c', 'fsync=on', '-c', 'synchronous_commit=on', '-c', 'full_page_writes=on']
    postgres(data, sockets, args, service=unit)
    try:
        deadline = time.monotonic()+40
        while time.monotonic() < deadline:
            if (sockets / '.s.PGSQL.5432').is_socket():
                state = (data / 'postmaster.pid').read_text().splitlines()
                if len(state) >= 8 and state[7].strip() == 'ready':
                    break
            if subprocess.run(['/usr/bin/systemctl','is-active','--quiet',unit],timeout=5).returncode:
                raise RuntimeError('Private PostgreSQL startup failed')
            time.sleep(0.25)
        else:
            raise TimeoutError('Database readiness timeout')
        yield
    finally:
        subprocess.run(['/usr/bin/systemctl','stop',unit],timeout=60,check=True,capture_output=True)
        if os.path.lexists(data / 'postmaster.pid') or any(sockets.iterdir()):
            raise RuntimeError('Database did not stop cleanly')
        check_cluster(data, sockets, cluster_id)


@contextlib.contextmanager
def workspace():
    # Keep the host path root-only. The client sees just the bind-mounted
    # socket directory. No path here is ever a production data directory.
    path = Path(tempfile.mkdtemp(prefix='zh-quota-', dir='/run'))
    sockets = path / 'socket'
    sockets.mkdir(mode=0o700)
    os.chown(sockets,70,70)
    sockets.chmod(0o711)
    try:
        yield path, sockets
    finally:
        if not any(sockets.iterdir()):
            sockets.rmdir()
            if not any(path.iterdir()):
                path.rmdir()
