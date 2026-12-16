"""Verify encrypted snapshot bytes before permitting local retention."""
import hashlib
import json
import re
import subprocess
import tarfile


def snapshot_id(lines):
    found = None
    for line in lines:
        event = json.loads(line)
        if not isinstance(event, dict) or event.get('message_type') not in ('status', 'summary'):
            raise ValueError('Unexpected backup result')
        if event['message_type'] == 'summary':
            value = event.get('snapshot_id')
            if found or not isinstance(value, str) or not re.fullmatch(r'[0-9a-f]{8}(?:[0-9a-f]{56})?', value):
                raise ValueError('Ambiguous snapshot')
            found = value
    if not found:
        raise ValueError('Missing snapshot')
    return found


def compare(stream, expected, directories):
    """Match the whole file set without extracting any path or creating a plaintext copy."""
    remaining = dict(expected)
    folders = set(directories)
    with tarfile.open(fileobj=stream, mode='r|') as archive:
        for member in archive:
            if member.isdir() and member.name in folders:
                folders.remove(member.name)
                continue
            if member.type not in (tarfile.REGTYPE, tarfile.AREGTYPE) or member.name not in remaining:
                raise ValueError('Unexpected read-back entry')
            size, checksum = remaining.pop(member.name)
            if member.size != size or member.issparse():
                raise ValueError('Unexpected read-back size or encoding')
            digest = hashlib.sha256()
            with archive.extractfile(member) as content:
                for block in iter(lambda: content.read(1024 * 1024), b''):
                    digest.update(block)
            if digest.hexdigest() != checksum:
                raise ValueError('Read-back digest mismatch')
    if remaining or folders:
        raise ValueError('Incomplete remote snapshot')


def upload(root, checksums, manifest_hash):
    root = root.resolve(strict=True)
    expected = {name: ((root / name).stat().st_size, digest) for name, digest in checksums.items()}
    expected['SHA256SUMS'] = ((root / 'SHA256SUMS').stat().st_size, manifest_hash)
    expected['.complete'] = (0, hashlib.sha256(b'').hexdigest())
    directories = {'sftp-hostkeys'} if (root / 'sftp-hostkeys').is_dir() else set()
    # Do not log restic JSON, repository URLs, file names or credentials.
    with subprocess.Popen(['restic', '--json', 'backup', '--tag', 'zawertun-host', '--', str(root)],
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            identifier = snapshot_id(proc.stdout)
            if proc.wait():
                raise ValueError('Backup incomplete')
        finally:
            if proc.poll() is None:
                proc.kill()
    # The source is timestamped. Always address the returned snapshot, never "latest".
    with subprocess.Popen(['restic', '--no-cache', 'dump', identifier + ':' + str(root), '/'],
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        try:
            compare(proc.stdout, expected, directories)
            # Drain tar padding and check the exit code even after an apparently valid EOF.
            for block in iter(lambda: proc.stdout.read(65536), b''):
                if block.strip(b'\0'):
                    raise ValueError('Trailing read-back data')
            if proc.wait():
                raise ValueError('Read-back failed')
        finally:
            if proc.poll() is None:
                proc.kill()
    return identifier
