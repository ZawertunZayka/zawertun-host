#!/usr/bin/env python3
"""Verify the checksum inventory and bounded system archives of a migration snapshot."""
import argparse
import hashlib
import io
import json
import pathlib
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
PLATFORM_SERVICES = {'backend', 'phpmyadmin', 'adminer', 'telegram-bot'}
KEY_FILES = {'authorized_keys', 'ssh_host_ed25519_key', 'ssh_host_ed25519_key.pub'}
REQUIRED = {'.env', 'docker-compose.yml', 'postgres.sql.gz', 'mariadb.sql.gz',
            'project-images.tar.gz', 'runtime-state.txt', 'active-services.txt', 'project-state.json'}
OPTIONAL = {'SOURCE_REVISION', 'archived.tar.gz', 'platform-secrets.tar.gz', 'operator-config.tar.gz'}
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


def project_states(path):
    states = json.loads(path.read_text())
    if not isinstance(states, list):
        raise ValueError('Invalid project state inventory')
    result = {}
    for project in states:
        if not isinstance(project, dict) or set(project) != {'id', 'storage_mb', 'execution_mode', 'status'}:
            raise ValueError('Invalid project state row')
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


def check_content(root):
    files = inventory(root)
    check_entries(root / 'project-images.tar.gz', 'images', is_image)
    if 'operator-config.tar.gz' in files:
        check_operator_archive(root / 'operator-config.tar.gz')
    if 'archived.tar.gz' in files:
        check_entries(root / 'archived.tar.gz', 'archived', is_archived)
    states = read_states(root / 'runtime-state.txt')
    projects = project_states(root / 'project-state.json')
    with tarfile.open(root / 'project-images.tar.gz', 'r|gz') as archive:
        images = {pathlib.PurePosixPath(member.name).stem: member.size // MIB
                  for member in archive if member.isreg()}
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
            with tarfile.open(root / volume, 'r:gz') as archive:
                names = set(archive.getnames())
                if './authorized_keys' not in names:
                    raise ValueError('SFTP public key is missing from its volume')
                if states[name] != 'created' and not {
                    './ssh_host_ed25519_key', './ssh_host_ed25519_key.pub'
                } <= names:
                    raise ValueError('Existing SFTP host keys are missing from its volume')


def digest(path):
    checksum = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(MIB), b''):
            checksum.update(chunk)
    return checksum.hexdigest()


def verify(root):
    files = inventory(root)
    for name in ('SHA256SUMS', '.complete'):
        path = root / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('Snapshot does not have a completion marker and checksum inventory')
    seen = set()
    for entry in (root / 'SHA256SUMS').read_text().splitlines():
        match = re.fullmatch(r'([a-f0-9]{64}) [ *]\./(.+)', entry)
        if not match or match[2] not in files or match[2] in seen:
            raise ValueError('Invalid checksum inventory')
        relative = match[2]
        seen.add(relative)
        if digest(root / relative) != match[1]:
            raise ValueError(f'Checksum failed for {relative}')
    if seen != files:
        raise ValueError('Incomplete checksum inventory')
    check_content(root)


def check_restore_capacity(root, destination):
    # Reserve the full logical allocation, including retired images. Sparse
    # archive extraction must not be allowed to consume the host's last blocks.
    required = 0
    for name in ('project-images.tar.gz', 'archived.tar.gz'):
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
    return {'images': images, 'containers': containers}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('verify', 'check-content', 'check-capacity', 'check-sftp-mounts', 'validate-database-names', 'write-artifact', 'manifest', 'running', 'capture-secrets', 'restore-secrets'))
    parser.add_argument('snapshot', type=pathlib.Path)
    parser.add_argument('--images', type=pathlib.Path)
    parser.add_argument('--installation', type=pathlib.Path)
    parser.add_argument('--system-root', type=pathlib.Path, default=pathlib.Path('/'))
    args = parser.parse_args()
    try:
        if args.action == 'check-sftp-mounts':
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
