#!/usr/bin/env python3
"""Verify the checksum inventory and bounded system archives of a migration snapshot."""
import argparse
import gzip
import hashlib
import zlib
import io
import json
import pathlib
import os
import subprocess
import re
import shlex
import shutil
import stat
import sys
import tarfile

UUID = r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
IMAGE = re.compile(UUID + r'\.img')
KEY_VOLUME = re.compile(r'zh-sshkeys-' + UUID + r'\.tar\.gz')
RUNTIME = re.compile(r'zh-(?:p|sftp)-' + UUID)
OTHER_RUNTIME = re.compile(r'zh-n2f-(?:sftp-|gateway-)?' + UUID)
ARCHIVE_MARKER = re.compile(UUID + r'\.retired')
TENANT_DATABASE = re.compile(r'p[0-9a-f]{12}x[a-z0-9]{6,16}')
PLATFORM_SERVICES = {'backend', 'runtime', 'phpmyadmin', 'adminer', 'telegram-bot'}
KEY_FILES = {'authorized_keys', 'ssh_host_ed25519_key', 'ssh_host_ed25519_key.pub'}
REQUIRED = {'.env', 'docker-compose.yml', 'postgres.sql.gz', 'mariadb.sql.gz',
            'project-images.tar.gz', 'runtime-state.txt', 'active-services.txt', 'project-state.json'}
OPTIONAL = {'SOURCE_REVISION', 'archived.tar.gz', 'account-storage.tar.gz', 'platform-secrets.tar.gz', 'operator-config.tar.gz'}
MIB = 1024**2
SECRET_FILE = 'microsoft-client-secret'
SECRET_CONTAINER_PATH = '/run/zawertun-secrets/' + SECRET_FILE
OPERATOR_FILES = {'zawertun/backup.env', 'zawertun/restic-password', 'zawertun/cloudflared.env',
                  'cloudflared/config.yml', 'cloudflared/config.yaml', 'cloudflared/credentials.json'}
OPERATOR_DIRS = {'operator-config', 'operator-config/zawertun', 'operator-config/cloudflared'}
CONFIG_MAX = MIB
RESTORE_RESERVE = 5 * 1024**3


def operator_name(name):
    return name in OPERATOR_FILES or bool(re.fullmatch(r'cloudflared/' + UUID + r'\.json', name))


def env_setting(text, name):
    values = []
    for line in text.splitlines():
        match = re.fullmatch(r'\s*(?:export\s+)?' + re.escape(name) + r'\s*=(.*)', line)
        if match:
            parts = shlex.split(match[1], comments=True)
            if len(parts) > 1:
                raise ValueError(f'Invalid {name} setting')
            values.append(parts[0] if parts else '')
    if len(values) > 1:
        raise ValueError(f'Duplicate {name} setting')
    return values[0] if values else ''


def private_config_bytes(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size > CONFIG_MAX:
        raise ValueError('Operator configuration must contain bounded regular files')
    if path.resolve() != path.absolute():
        raise ValueError('Operator configuration paths must not contain symlinks')
    data = path.read_bytes()
    if len(data) > CONFIG_MAX:
        raise ValueError('Operator configuration exceeds its file limit')
    return data


def check_operator_archive(path):
    seen = set()
    total = 0
    with tarfile.open(path, 'r|gz') as archive:
        for member in archive:
            name = member.name.rstrip('/')
            if name in seen:
                raise ValueError('Duplicate operator configuration artifact')
            seen.add(name)
            if member.isdir() and name in OPERATOR_DIRS:
                continue
            if not name.startswith('operator-config/') or not member.isreg() or member.linkname:
                raise ValueError('Invalid operator configuration artifact type')
            if not operator_name(name.removeprefix('operator-config/')) or not 0 <= member.size <= CONFIG_MAX:
                raise ValueError('Invalid operator configuration name or size')
            total += member.size
            if total > 4 * CONFIG_MAX:
                raise ValueError('Operator configuration exceeds the maximum size')
    if not OPERATOR_DIRS <= seen:
        raise ValueError('Incomplete operator configuration archive')


def capture_operator_config(root, source, system_root):
    candidates = {
        'zawertun/backup.env': system_root / 'etc' / 'zawertun' / 'backup.env',
        'zawertun/cloudflared.env': source / '.env.cloudflared',
        'cloudflared/config.yml': system_root / 'etc' / 'cloudflared' / 'config.yml',
        'cloudflared/config.yaml': system_root / 'etc' / 'cloudflared' / 'config.yaml',
    }
    cloudflared = system_root / 'etc' / 'cloudflared'
    for path in cloudflared.glob('*.json'):
        if re.fullmatch(UUID + r'\.json', path.name):
            candidates['cloudflared/' + path.name] = path
    captured = {}
    for name, path in candidates.items():
        try:
            info = path.lstat()
        except FileNotFoundError:
            continue
        captured[name] = private_config_bytes(path)
    backup_settings = captured.get('zawertun/backup.env')
    if backup_settings:
        password_file = env_setting(backup_settings.decode(), 'RESTIC_PASSWORD_FILE')
        if password_file:
            original = pathlib.Path(password_file)
            password_path = system_root / str(original).lstrip('/') if original.is_absolute() else source / original
            captured['zawertun/restic-password'] = private_config_bytes(password_path)
    for name in ('cloudflared/config.yml', 'cloudflared/config.yaml'):
        if name not in captured:
            continue
        for line in captured[name].decode().splitlines():
            match = re.fullmatch(r'\s*credentials-file\s*:\s*(.*?)\s*', line)
            if not match:
                continue
            value = shlex.split(match[1], comments=True)
            if len(value) != 1 or not value[0]:
                raise ValueError('Invalid Cloudflare credentials-file setting')
            original = pathlib.Path(value[0])
            credential_path = system_root / str(original).lstrip('/') if original.is_absolute() else cloudflared / original
            data = private_config_bytes(credential_path)
            basename = original.name if re.fullmatch(UUID + r'\.json', original.name) else 'credentials.json'
            artifact = 'cloudflared/' + basename
            if artifact in captured and captured[artifact] != data:
                raise ValueError('Conflicting Cloudflare credential files require operator review')
            captured[artifact] = data
    if not captured:
        return
    if sum(map(len, captured.values())) > 4 * CONFIG_MAX:
        raise ValueError('Operator configuration exceeds the maximum size')
    with tarfile.open(root / 'operator-config.tar.gz', 'w:gz') as archive:
        for directory in sorted(OPERATOR_DIRS):
            member = tarfile.TarInfo(directory)
            member.type = tarfile.DIRTYPE
            member.mode = 0o700
            archive.addfile(member)
        for name, data in captured.items():
            member = tarfile.TarInfo('operator-config/' + name)
            member.size = len(data)
            member.mode = 0o600
            archive.addfile(member, io.BytesIO(data))


def restore_operator_config(root, destination):
    archive_path = root / 'operator-config.tar.gz'
    if not archive_path.exists():
        return
    check_operator_archive(archive_path)
    directory = destination / 'backups' / 'restored-settings'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.resolve() != directory.absolute():
        raise ValueError('Inactive operator-configuration path must not contain symlinks')
    with tarfile.open(archive_path, 'r:gz') as archive:
        for member in archive:
            if member.isdir():
                continue
            target = directory / member.name.removeprefix('operator-config/')
            target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            if target.parent.resolve() != target.parent.absolute():
                raise ValueError('Inactive operator-configuration directory must not contain symlinks')
            data = archive.extractfile(member).read(CONFIG_MAX + 1)
            if target.exists() or target.is_symlink():
                info = target.lstat()
                if not stat.S_ISREG(info.st_mode) or target.read_bytes() != data or info.st_mode & 0o077:
                    raise ValueError('Existing inactive operator configuration requires review')
                continue
            with target.open('xb') as handle:
                target.chmod(0o600)
                handle.write(data)


def check_entries(archive_path, top, predicate):
    if not archive_path.is_file() or archive_path.is_symlink():
        raise ValueError(f'Invalid archive: {archive_path.name}')
    seen = set()
    with tarfile.open(archive_path, 'r|gz') as archive:
        for member in archive:
            name = member.name.rstrip('/')
            if name in seen:
                raise ValueError(f'Duplicate member in {archive_path.name}')
            seen.add(name)
            if name == top:
                if not member.isdir():
                    raise ValueError(f'Invalid top directory in {archive_path.name}')
                continue
            if not name.startswith(top + '/') or not member.isreg() or member.linkname:
                raise ValueError(f'Unexpected member type in {archive_path.name}')
            relative = name[len(top) + 1:]
            if predicate is is_archived and ARCHIVE_MARKER.fullmatch(relative) and member.size:
                if member.size > 512:
                    raise ValueError(f'Unexpected member name or size in {archive_path.name}')
                handle = archive.extractfile(member)
                data = handle.read(513) if handle else b''
                accepted = is_archived(relative, member.size, data)
            else:
                accepted = predicate(relative, member.size)
            if not accepted:
                raise ValueError(f'Unexpected member name or size in {archive_path.name}')
    if top not in seen:
        raise ValueError(f'Missing top directory in {archive_path.name}')


def image_size(size):
    return 64 * MIB <= size <= 4096 * MIB and size % MIB == 0


def is_image(name, size):
    return bool(IMAGE.fullmatch(name) and image_size(size))


def is_archived(name, size, data=None):
    if is_image(name, size):
        return True
    if not ARCHIVE_MARKER.fullmatch(name):
        return False
    if size == 0:
        return True  # Legacy marker created before owner archive accounting.
    if data is None or len(data) != size or size > 512:
        return False
    try:
        value = json.loads(data)
        owner = value['owner']
        allocated = value['bytes']
        return (set(value) == {'owner', 'bytes'} and isinstance(owner, str)
                and re.fullmatch(UUID, owner) is not None
                and isinstance(allocated, int) and not isinstance(allocated, bool)
                and allocated >= 0)
    except (UnicodeDecodeError, json.JSONDecodeError, KeyError, TypeError):
        return False


def is_key(name, size):
    return name in KEY_FILES and 0 < size <= 65536


def check_host_identity(archive, required):
    """Compare the archived Ed25519 host pair without persisting private bytes."""
    private = './ssh_host_ed25519_key'
    public = private + '.pub'
    names = set(archive.getnames())
    if not required and names.isdisjoint({private, public}):
        return
    if not {private, public} <= names:
        raise ValueError('Existing SFTP host keys are missing from its volume')
    saved = archive.extractfile(public).read(65537).strip()
    if len(saved.splitlines()) != 1 or saved.split()[:1] != [b'ssh-ed25519']:
        raise ValueError('Invalid SFTP host public key')
    with os.fdopen(os.memfd_create('sftp-host-check'), 'w+b') as handle:
        fd = handle.fileno()
        os.fchmod(fd, 0o600)
        handle.write(archive.extractfile(private).read(65537))
        handle.seek(0)
        try:
            derived = subprocess.run(
                ['/usr/bin/ssh-keygen', '-y', '-P', '', '-f', f'/proc/self/fd/{fd}'],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                pass_fds=(fd,), timeout=5, env={'LC_ALL': 'C'},
            )
        except subprocess.TimeoutExpired:
            raise ValueError('SFTP host key verification timed out') from None
        if derived.returncode or derived.stdout.split()[:2] != saved.split()[:2]:
            raise ValueError('Invalid or mismatched SFTP host key pair')


def tenant_database_names(data):
    if len(data) > MIB:
        raise ValueError('Tenant database inventory exceeds its size limit')
    try:
        text = data.decode('ascii')
    except UnicodeDecodeError as error:
        raise ValueError('Invalid tenant database inventory encoding') from error
    if not text:
        return []
    names = text.splitlines()
    if len(names) > 360 or len(set(names)) != len(names):
        raise ValueError('Invalid tenant database inventory')
    if any(TENANT_DATABASE.fullmatch(name) is None for name in names):
        raise ValueError('Invalid tenant database name')
    return names


def check_sftp_mounts(identifier, mounts):
    if not re.fullmatch(UUID, identifier) or not isinstance(mounts, list):
        raise ValueError('Invalid source SFTP mount inventory')
    if len(mounts) != 2 or not all(isinstance(mount, dict) for mount in mounts):
        raise ValueError('Source SFTP has unexpected mounts requiring operator review')
    keys = [mount for mount in mounts if mount.get('Destination') == '/keys']
    files = [mount for mount in mounts if mount.get('Destination') == '/srv/files']
    if len(keys) != 1 or keys[0].get('Type') != 'volume' or keys[0].get('Name') != 'zh-sshkeys-' + identifier:
        raise ValueError('Source SFTP uses unexpected host-key storage; repair per-project keys before migration')
    if len(files) != 1 or files[0].get('Type') != 'bind' or files[0].get('RW') is not True or files[0].get('Source') != '/opt/zawertun-host/data/projects/' + identifier:
        raise ValueError('Source SFTP file mount does not match its saved project')


def configured_secret(root):
    value = env_setting((root / '.env').read_text(), 'MICROSOFT_CLIENT_SECRET_FILE')
    if value and value != SECRET_CONTAINER_PATH:
        raise ValueError('Use the canonical /run/zawertun-secrets/microsoft-client-secret path before migration')
    return bool(value)


def capture_secrets(root, source):
    if not configured_secret(root):
        return
    secret = source / 'data' / 'platform-secrets' / SECRET_FILE
    info = secret.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size > 4096 or info.st_size < 16:
        raise ValueError('Microsoft application secret must be a bounded regular file')
    if info.st_mode & 0o077:
        raise ValueError('Microsoft application secret must have mode 0600')
    if secret.resolve() != secret.absolute():
        raise ValueError('Microsoft application secret path must not contain symlinks')
    with tarfile.open(root / 'platform-secrets.tar.gz', 'w:gz') as archive:
        archive.add(secret.parent, arcname='platform-secrets', recursive=False)
        archive.add(secret, arcname='platform-secrets/' + SECRET_FILE)


def restore_secrets(root, destination):
    if not configured_secret(root):
        return
    directory = destination / 'data' / 'platform-secrets'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.is_symlink() or directory.resolve() != directory.absolute():
        raise ValueError('Platform-secret directory must not contain symlinks')
    target = directory / SECRET_FILE
    with tarfile.open(root / 'platform-secrets.tar.gz', 'r:gz') as archive:
        data = archive.extractfile('platform-secrets/' + SECRET_FILE).read(4097)
    if not 16 <= len(data) <= 4096:
        raise ValueError('Invalid Microsoft secret-file size')
    if target.exists() or target.is_symlink():
        info = target.lstat()
        if not stat.S_ISREG(info.st_mode) or target.read_bytes() != data or info.st_mode & 0o077:
            raise ValueError('Existing Microsoft secret requires operator review')
        return
    with target.open('xb') as handle:
        target.chmod(0o600)
        handle.write(data)


def snapshot_storage_mode(root):
    value = env_setting((root / '.env').read_text(), 'STORAGE_MODE') or 'project'
    if value not in {'project', 'account'}:
        raise ValueError('Invalid snapshot storage mode')
    return value


def project_states(path, storage_mode='project'):
    return validate_projects(json.loads(path.read_text()), storage_mode)


def project_query(root):
    owner = "'owner_id',user_id," if snapshot_storage_mode(root) == 'account' else ''
    return ("SELECT coalesce(json_agg(json_build_object('id',id," + owner +
            "'storage_mb',storage_mb,'execution_mode',execution_mode,'status',status)),'[]') FROM public.projects")


def compare_projects(root, stream):
    mode = snapshot_storage_mode(root)
    expected = project_states(root / 'project-state.json', mode)
    data = stream.read(MIB + 1)
    if len(data) > MIB:
        raise ValueError('Restored inventory exceeds limit')
    actual = validate_projects(json.loads(data), mode)
    if actual != expected:
        raise ValueError('Restored PostgreSQL projects differ from snapshot')
    return len(actual)


def validate_projects(states, storage_mode):
    if not isinstance(states, list):
        raise ValueError('Invalid project state inventory')
    result = {}
    for project in states:
        fields = {'id', 'storage_mb', 'execution_mode', 'status'}
        if storage_mode == 'account':
            fields.add('owner_id')
        if not isinstance(project, dict) or set(project) != fields:
            raise ValueError('Invalid project state row')
        if storage_mode == 'account' and (not isinstance(project['owner_id'], str) or not re.fullmatch(UUID, project['owner_id'])):
            raise ValueError('Invalid saved project owner')
        identifier = project['id']
        if not isinstance(identifier, str) or not re.fullmatch(UUID, identifier) or identifier in result:
            raise ValueError('Invalid or duplicate project identifier')
        size = project['storage_mb']
        if not isinstance(size, int) or isinstance(size, bool) or not image_size(size * MIB):
            raise ValueError('Invalid saved project allocation')
        if not isinstance(project['status'], str) or project['status'] not in {'running', 'stopped', 'error'}:
            raise ValueError('Finish pending project lifecycle operations before migration')
        if not isinstance(project['execution_mode'], str) or project['execution_mode'] not in {'docker', 'static'}:
            raise ValueError('Migrate unfinished shared PHP projects to isolated Docker before exporting')
        result[identifier] = project
    return result


def read_states(path):
    states = {}
    for line in path.read_text().splitlines():
        fields = line.split()
        if len(fields) != 2:
            raise ValueError('Malformed runtime state')
        name, state = fields
        if not RUNTIME.fullmatch(name):
            # net2ftp credentials are short-lived and should be issued again on the target.
            if OTHER_RUNTIME.fullmatch(name):
                continue
            # Legacy replaced containers may have platform labels. They are historical artifacts.
            if re.fullmatch(RUNTIME.pattern + r'[-_].+', name):
                continue
            raise ValueError('Unknown platform runtime name')
        if name in states or state not in {'running', 'exited', 'created'}:
            raise ValueError(f'Invalid state for {name}')
        states[name] = state
    return states


def inventory(root):
    expected = REQUIRED | OPTIONAL
    allowed = set()
    for path in root.iterdir():
        if path.name in {'SHA256SUMS', '.complete'}:
            continue
        if path.name == 'sftp-hostkeys':
            if not path.is_dir() or path.is_symlink():
                raise ValueError('Invalid SFTP host-key directory')
            for volume in path.iterdir():
                if not volume.is_file() or volume.is_symlink() or not KEY_VOLUME.fullmatch(volume.name):
                    raise ValueError('Unexpected SFTP volume archive')
                allowed.add('sftp-hostkeys/' + volume.name)
        elif path.name in expected and path.is_file() and not path.is_symlink():
            allowed.add(path.name)
        else:
            raise ValueError('Unexpected snapshot artifact')
    if not REQUIRED <= allowed:
        raise ValueError('Required snapshot artifacts are missing')
    return allowed


def shared_metadata(value, owner):
    if not isinstance(value, dict) or set(value) != {'owner', 'generation', 'quota_mib', 'state', 'projects'}:
        raise ValueError('Invalid shared account metadata')
    if value['owner'] != owner or owner == '00000000-0000-0000-0000-000000000000' or not isinstance(value['generation'], str) or not re.fullmatch(UUID, value['generation']) or value['generation'] == '00000000-0000-0000-0000-000000000000':
        raise ValueError('Invalid shared account identity')
    if value['state'] != 'ready' or type(value['quota_mib']) is not int or not image_size(value['quota_mib'] * MIB):
        raise ValueError('Shared account must be ready with a supported quota')
    if not isinstance(value['projects'], dict) or len(value['projects']) > 100:
        raise ValueError('Invalid shared project bindings')
    for identifier, binding in value['projects'].items():
        if not re.fullmatch(UUID, identifier) or identifier == '00000000-0000-0000-0000-000000000000' or not isinstance(binding, dict) or set(binding) != {'uid', 'state'}:
            raise ValueError('Invalid shared project binding')
        if binding['state'] != 'ready' or type(binding['uid']) is not int or not (binding['uid'] == 1000 or 20000 <= binding['uid'] <= 89999):
            raise ValueError('Finish pending shared project operations before backup')
    return value


def check_shared_entries(path, projects):
    """Strictly validate the distinct account archive; never treat it as project images.

    Retired snapshots contain a private whole-account filesystem. Their marker
    binds the image hash, owner and original project; they cannot be restored by
    the legacy per-project archive path.
    """
    directories = {'account-images', 'account-meta', 'account-archives'}
    seen, images, metadata, retired_images, markers = set(), {}, {}, {}, {}
    bounded_metadata_bytes = 0
    with tarfile.open(path, 'r|gz') as archive:
        for member in archive:
            name = member.name.rstrip('/')
            if name in seen or len(seen) >= 50000:
                raise ValueError('Duplicate or excessive shared account artifacts')
            seen.add(name)
            if name in directories and member.isdir():
                if member.uid != 0 or member.mode & 0o077:
                    raise ValueError('Shared archive directories must be root private')
                continue
            parts = name.split('/')
            if len(parts) != 2 or parts[0] not in directories or not member.isreg() or member.linkname or member.uid != 0 or member.mode & 0o077:
                raise ValueError('Invalid shared account archive member')
            top, filename = parts
            if top in {'account-images', 'account-archives'} and IMAGE.fullmatch(filename) and image_size(member.size):
                identifier = filename.removesuffix('.img')
                if top == 'account-images':
                    images[identifier] = member.size // MIB
                else:
                    checksum = hashlib.sha256()
                    source = archive.extractfile(member)
                    for chunk in iter(lambda: source.read(MIB), b''):
                        checksum.update(chunk)
                    retired_images[identifier] = (member.size, checksum.hexdigest())
                continue
            if top == 'account-meta' and re.fullmatch(UUID + r'\.json', filename) and 0 < member.size <= 65536:
                bounded_metadata_bytes += member.size
                if bounded_metadata_bytes > 16 * MIB or len(metadata) >= 10000:
                    raise ValueError('Shared account metadata exceeds its inventory limit')
                owner = filename.removesuffix('.json')
                metadata[owner] = shared_metadata(json.loads(archive.extractfile(member).read(65537)), owner)
                continue
            if top == 'account-archives' and ARCHIVE_MARKER.fullmatch(filename) and 0 < member.size <= 4096:
                bounded_metadata_bytes += member.size
                if bounded_metadata_bytes > 16 * MIB:
                    raise ValueError('Shared archive metadata exceeds its inventory limit')
                identifier = filename.removesuffix('.retired')
                value = json.loads(archive.extractfile(member).read(4097))
                fields = {'format', 'project', 'project_uid', 'owner', 'account_generation', 'bytes', 'sha256', 'project_tree_sha256'}
                if not isinstance(value, dict) or set(value) != fields or value['format'] != 'shared-account-snapshot-v1' or value['project'] != identifier:
                    raise ValueError('Invalid private shared snapshot marker')
                if identifier == '00000000-0000-0000-0000-000000000000' or any(not isinstance(value[k], str) or not re.fullmatch(UUID, value[k]) or value[k] == '00000000-0000-0000-0000-000000000000' for k in ('owner', 'account_generation')):
                    raise ValueError('Invalid private shared snapshot identity')
                if type(value['project_uid']) is not int or not (value['project_uid'] == 1000 or 20000 <= value['project_uid'] <= 89999):
                    raise ValueError('Invalid private shared snapshot UID')
                if type(value['bytes']) is not int or not image_size(value['bytes']) or any(not isinstance(value[k], str) or not re.fullmatch(r'[0-9a-f]{64}', value[k]) for k in ('sha256', 'project_tree_sha256')):
                    raise ValueError('Invalid private shared snapshot integrity metadata')
                markers[identifier] = value
                continue
            raise ValueError('Unexpected shared account artifact; pending recovery must finish before backup')
    if not directories <= seen or set(images) != set(metadata):
        raise ValueError('Incomplete shared account storage archive')
    bindings = {}
    for owner, value in metadata.items():
        if images[owner] != value['quota_mib']:
            raise ValueError('Shared pool capacity differs from its manifest')
        for identifier in value['projects']:
            if identifier in bindings:
                raise ValueError('Duplicate shared project owner')
            bindings[identifier] = {'owner': owner, 'quota': value['quota_mib']}
    for identifier, project in projects.items():
        binding = bindings.get(identifier)
        if binding is None and project['status'] == 'error':
            continue
        if binding != {'owner': project['owner_id'], 'quota': project['storage_mb']}:
            raise ValueError('Shared project owner, binding or quota differs from PostgreSQL inventory')
    if not set(bindings) <= set(projects):
        raise ValueError('Orphan shared project binding requires review')
    if set(retired_images) != set(markers):
        raise ValueError('Incomplete private shared snapshots')
    for identifier, marker in markers.items():
        if retired_images[identifier] != (marker['bytes'], marker['sha256']):
            raise ValueError('Private shared snapshot checksum differs from its marker')
    return bindings


def capture_account_storage(root, installation):
    """Quiesced backup assembly; lock broker mutations and freeze each pool once."""
    from shared_account_storage import SharedAccountStorage
    data = installation / 'data'
    if data.resolve() != data.absolute():
        raise ValueError('Shared capture requires the canonical installation data directory')
    if snapshot_storage_mode(installation) != 'account':
        raise ValueError('Shared storage capture requires explicit account mode')
    if (data / '.account-migration.pending').exists() or (data / '.account-migration.pending').is_symlink():
        raise ValueError('Finish storage migration before creating a backup')
    engine = SharedAccountStorage(data)
    frozen = []
    with engine.locked():
        # A migration may have published its fence while capture waited for
        # this same writer lock. Never freeze/archive that intermediate state.
        pending = data / '.account-migration.pending'
        if pending.exists() or pending.is_symlink():
            raise ValueError('Finish storage migration before creating a backup')
        if any((data / 'images').iterdir()):
            raise ValueError('Mixed legacy and shared active images require review')
        for path in (data / 'account-meta').iterdir():
            if path.name != '.writer.lock' and not re.fullmatch(UUID + r'\.json', path.name):
                raise ValueError('Finish shared storage recovery before backup')
        manifests = [engine.read(path.stem) for path in (data / 'account-meta').glob('*.json')]
        for manifest in manifests:
            engine.verify_pool(manifest)
            for identifier, binding in manifest['projects'].items():
                engine.verify_binding(engine.pool(manifest['owner']) / identifier, data / 'projects' / identifier, binding['uid'])
        try:
            for manifest in manifests:
                engine.mark_freeze(manifest)
                frozen.append(manifest)
                subprocess.run(['fsfreeze', '--freeze', str(engine.pool(manifest['owner']))], check=True, timeout=15, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            command = ['tar', '--sparse', '--numeric-owner', '--exclude=account-meta/.writer.lock', '--exclude=account-meta/.freeze-*', '-czf', '-', '-C', str(data), 'account-images', 'account-meta', 'account-archives']
            with subprocess.Popen(command, stdout=subprocess.PIPE) as process:
                try:
                    write_backup_artifact(root / 'account-storage.tar.gz', process.stdout)
                except BaseException:
                    process.kill()
                    process.wait()
                    raise
                if process.wait() != 0:
                    raise ValueError('Shared storage archive failed')
        finally:
            failure = False
            for manifest in reversed(frozen):
                try:
                    engine.recover_thaw(manifest)
                except BaseException:
                    failure = True
            if failure:
                # backup.sh must not resume mutators after an uncertain thaw.
                marker = root / '.account-thaw-failed'
                with marker.open('xb') as handle:
                    os.fchmod(handle.fileno(), 0o600)
                    handle.write(b'Shared account filesystem thaw requires root recovery\n')
                    handle.flush()
                    os.fsync(handle.fileno())
                raise ValueError('Shared pool thaw failed; keep all mutators stopped')


def check_sql_dump(path):
    # A checksum can match a truncated dump if compression failed before
    # inventory capture. Read to EOF to validate every gzip member and CRC.
    try:
        with gzip.open(path, 'rb') as source:
            if not source.read(1):
                raise ValueError(f'Empty SQL dump: {path.name}')
            while source.read(MIB):
                pass
    except (gzip.BadGzipFile, EOFError, zlib.error):
        raise ValueError(f'Invalid compressed SQL dump: {path.name}') from None


def check_content(root):
    files = inventory(root)
    for name in ('postgres.sql.gz', 'mariadb.sql.gz'):
        check_sql_dump(root / name)
    check_entries(root / 'project-images.tar.gz', 'images', is_image)
    if 'operator-config.tar.gz' in files:
        check_operator_archive(root / 'operator-config.tar.gz')
    if 'archived.tar.gz' in files:
        check_entries(root / 'archived.tar.gz', 'archived', is_archived)
    states = read_states(root / 'runtime-state.txt')
    mode = snapshot_storage_mode(root)
    projects = project_states(root / 'project-state.json', mode)
    with tarfile.open(root / 'project-images.tar.gz', 'r|gz') as archive:
        images = {pathlib.PurePosixPath(member.name).stem: member.size // MIB
                  for member in archive if member.isreg()}
    if mode == 'account':
        if images or 'account-storage.tar.gz' not in files:
            raise ValueError('Shared mode requires its account archive and no legacy project images')
        bindings = check_shared_entries(root / 'account-storage.tar.gz', projects)
        images = {identifier: value['quota'] for identifier, value in bindings.items()}
    elif 'account-storage.tar.gz' in files:
        raise ValueError('Shared account artifact is not allowed in legacy storage mode')
    for identifier, project in projects.items():
        if images.get(identifier) != project['storage_mb'] and not (project['status'] == 'error' and identifier not in images):
            raise ValueError('Project image missing or different size')
        if project['execution_mode'] == 'docker' and project['status'] in {'running', 'stopped'}:
            if 'zh-p-' + identifier not in states:
                raise ValueError('Docker runtime missing from snapshot')
    if not set(images) <= set(projects):
        raise ValueError('Orphan project image requires review')
    if configured_secret(root):
        if 'platform-secrets.tar.gz' not in files:
            raise ValueError('Microsoft application secret is missing from snapshot')
        check_entries(root / 'platform-secrets.tar.gz', 'platform-secrets',
                      lambda name, size: name == SECRET_FILE and 16 <= size <= 4096)
        with tarfile.open(root / 'platform-secrets.tar.gz', 'r:gz') as archive:
            if not any(member.name == 'platform-secrets/' + SECRET_FILE for member in archive):
                raise ValueError('Microsoft application secret archive is empty')
    elif 'platform-secrets.tar.gz' in files:
        raise ValueError('Unexpected Microsoft application secret archive')
    services = (root / 'active-services.txt').read_text().split()
    if not set(services) <= PLATFORM_SERVICES or len(set(services)) != len(services):
        raise ValueError('Invalid source service state')
    for relative in files:
        if relative.startswith('sftp-hostkeys/'):
            check_entries(root / relative, '.', is_key)
            identifier = pathlib.Path(relative).name[len('zh-sshkeys-'):-len('.tar.gz')]
            runtime = 'zh-sftp-' + identifier
            with tarfile.open(root / relative, 'r:gz') as archive:
                if runtime in states and './authorized_keys' not in archive.getnames():
                    raise ValueError('SFTP public key is missing from its volume')
                check_host_identity(archive, required=runtime in states and states[runtime] != 'created')
    for name in states:
        identifier = name.removeprefix('zh-sftp-').removeprefix('zh-p-')
        if identifier not in projects or projects[identifier]['execution_mode'] != 'docker':
            raise ValueError('Runtime does not belong to a saved Docker project')
        if identifier not in images:
            raise ValueError('Saved runtime has no project image')
        if name.startswith('zh-sftp-'):
            volume = 'sftp-hostkeys/zh-sshkeys-' + name.removeprefix('zh-sftp-') + '.tar.gz'
            if volume not in files:
                raise ValueError(f'Missing SFTP volume for {name}')


def digest(path):
    checksum = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(MIB), b''):
            checksum.update(chunk)
    return checksum.hexdigest()


def snapshot_checksums(root):
    files = inventory(root)
    for name in ('SHA256SUMS', '.complete'):
        path = root / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('Snapshot does not have a completion marker and checksum inventory')
    seen = {}
    # Names are ASCII and bounded by the inventory allowlist. Reject
    # oversized input before allocating it, including a file growing in place.
    limit = sum(len(name) + 71 for name in files)
    with (root / 'SHA256SUMS').open('rb') as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit or not raw.isascii():
        raise ValueError('Invalid checksum inventory')
    for entry in raw.decode('ascii').splitlines():
        match = re.fullmatch(r'([a-f0-9]{64}) [ *]\./(.+)', entry)
        if not match or match[2] not in files or match[2] in seen:
            raise ValueError('Invalid checksum inventory')
        relative = match[2]
        seen[relative] = match[1]
    if seen.keys() != files:
        raise ValueError('Incomplete checksum inventory')
    return seen, hashlib.sha256(raw).hexdigest()


def verify(root):
    checksums, _ = snapshot_checksums(root)
    for relative, expected in checksums.items():
        if digest(root / relative) != expected:
            raise ValueError(f'Checksum failed for {relative}')
    check_content(root)


def check_restore_capacity(root, destination):
    # Reserve the full logical allocation, including retired images. Sparse
    # archive extraction must not be allowed to consume the host's last blocks.
    required = 0
    for name in ('project-images.tar.gz', 'archived.tar.gz', 'account-storage.tar.gz'):
        path = root / name
        if not path.exists():
            continue
        with tarfile.open(path, 'r|gz') as archive:
            required += sum(member.size for member in archive if member.isreg())
    if required + RESTORE_RESERVE > shutil.disk_usage(destination / 'data').free:
        raise ValueError('Insufficient capacity for active and archived images, including the host disk reserve')


def write_backup_artifact(path, source):
    # Mutators are stopped by backup.sh. Bound output growth as it is written
    # rather than relying on estimates of SQL compression or sparse tar sizes.
    with path.open('xb') as destination:
        path.chmod(0o600)
        while True:
            chunk = source.read(MIB)
            if not chunk:
                break
            if shutil.disk_usage(path.parent).free < RESTORE_RESERVE + len(chunk):
                raise ValueError('Backup stopped to preserve the host disk reserve')
            destination.write(chunk)
            destination.flush()


def runtime_manifest(root, images_dir):
    images = []
    mode = snapshot_storage_mode(root)
    if mode == 'account':
        projects = project_states(root / 'project-state.json', mode)
        bindings = check_shared_entries(root / 'account-storage.tar.gz', projects)
        for owner in set(value['owner'] for value in bindings.values()):
            image = images_dir / (owner + '.img')
            expected = next(value['quota'] for value in bindings.values() if value['owner'] == owner)
            if image.is_symlink() or not image.is_file() or image.stat().st_size != expected * MIB:
                raise ValueError('Restored shared image differs from the snapshot inventory')
        images = [{'id': identifier, 'sizeMb': value['quota']} for identifier, value in sorted(bindings.items())]
    else:
        for image in sorted(images_dir.iterdir()):
            size = image.stat().st_size
            if not image.is_file() or image.is_symlink() or not is_image(image.name, size):
                raise ValueError('Restored image violates the snapshot inventory')
            images.append({'id': image.stem, 'sizeMb': size // MIB})
    containers = []
    for name, state in read_states(root / 'runtime-state.txt').items():
        if name.startswith('zh-sftp-'):
            identifier = name.removeprefix('zh-sftp-')
            path = root / 'sftp-hostkeys' / f'zh-sshkeys-{identifier}.tar.gz'
            with tarfile.open(path, 'r:gz') as archive:
                public_key = archive.extractfile('./authorized_keys').read().decode().strip()
            containers.append({'id': identifier, 'type': 'sftp', 'state': state, 'publicKey': public_key})
        else:
            containers.append({'id': name.removeprefix('zh-p-'), 'type': 'app', 'state': state})
    result = {'images': images, 'containers': containers}
    if mode == 'account':
        result['storageMode'] = 'account'
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('upload-restic', 'project-query', 'compare-projects', 'verify', 'check-content', 'check-capacity', 'check-sftp-mounts', 'validate-database-names', 'write-artifact', 'manifest', 'running', 'capture-secrets', 'restore-secrets', 'storage-mode', 'capture-account-storage'))
    parser.add_argument('snapshot', type=pathlib.Path)
    parser.add_argument('--images', type=pathlib.Path)
    parser.add_argument('--installation', type=pathlib.Path)
    parser.add_argument('--system-root', type=pathlib.Path, default=pathlib.Path('/'))
    args = parser.parse_args()
    try:
        if args.action == 'upload-restic':
            from restic_readback import upload
            try:
                checksums, manifest_hash = snapshot_checksums(args.snapshot)
                snapshot_id = upload(args.snapshot, checksums, manifest_hash)
            except (OSError, ValueError, KeyError, TypeError, tarfile.TarError, subprocess.SubprocessError):
                parser.exit(1, 'Restic upload or read-back failed. Preserve the local snapshot.\n')
            print(f'Restic snapshot verified: {snapshot_id}')
        elif args.action == 'project-query':
            print(project_query(args.snapshot))
        elif args.action == 'compare-projects':
            count = compare_projects(args.snapshot, sys.stdin.buffer)
            print(f'Verified {count} restored projects')
        elif args.action == 'storage-mode':
            print(snapshot_storage_mode(args.snapshot))
        elif args.action == 'capture-account-storage':
            if not args.installation:
                parser.error('capture-account-storage requires --installation')
            capture_account_storage(args.snapshot, args.installation)
        elif args.action == 'check-sftp-mounts':
            check_sftp_mounts(str(args.snapshot), json.loads(sys.stdin.buffer.read(MIB)))
        elif args.action == 'validate-database-names':
            data = sys.stdin.buffer.read(MIB + 1)
            for name in tenant_database_names(data):
                print(name)
        elif args.action == 'write-artifact':
            write_backup_artifact(args.snapshot, sys.stdin.buffer)
        elif args.action == 'verify':
            verify(args.snapshot)
        elif args.action == 'check-content':
            check_content(args.snapshot)
        elif args.action == 'check-capacity':
            if not args.installation:
                parser.error('check-capacity requires --installation')
            verify(args.snapshot)
            check_restore_capacity(args.snapshot, args.installation)
        elif args.action == 'manifest':
            if not args.images:
                parser.error('manifest requires --images')
            print(json.dumps(runtime_manifest(args.snapshot, args.images)))
        elif args.action in {'capture-secrets', 'restore-secrets'}:
            if not args.installation:
                parser.error('secret operations require --installation')
            if args.action == 'capture-secrets':
                capture_secrets(args.snapshot, args.installation)
                capture_operator_config(args.snapshot, args.installation, args.system_root)
            else:
                verify(args.snapshot)
                restore_secrets(args.snapshot, args.installation)
                restore_operator_config(args.snapshot, args.installation)
        else:
            for name, state in read_states(args.snapshot / 'runtime-state.txt').items():
                if state == 'running':
                    print(name)
    except (OSError, ValueError, KeyError, tarfile.TarError) as error:
        parser.exit(1, f'Migration snapshot rejected: {error}\n')


if __name__ == '__main__':
    main()
