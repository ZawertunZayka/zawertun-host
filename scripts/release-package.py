#!/usr/bin/env python3
"""Create/verify immutable source releases, never install or restore live state.

Embedded hashes prove internal integrity, not publisher authenticity. Obtain an
expected archive SHA-256 through a trusted channel before deploying; the commit
field alone cannot authenticate an arbitrary archive's claimed Git provenance.
"""
import argparse
import gzip
import hashlib
import io
import json
import os
import pathlib
import re
import stat
import subprocess
import tarfile
import tempfile
import zlib

FORMAT = 1
MANIFEST = 'RELEASE.json'
CHUNK = 65536
MAX_FILES = 20000
MAX_FILE = 64 * 1024**2
MAX_TOTAL = 512 * 1024**2
MAX_MANIFEST = 8 * 1024**2
MAX_ARCHIVE = MAX_TOTAL + MAX_MANIFEST + MAX_FILES * 1024 + 10240
ROOTS = {'apps', 'docker', 'infra', 'scripts', 'rust', 'docs'}
ROOT_FILES = {'README.md', 'LICENSE', 'LICENSE.md', 'docker-compose.yml',
              'compose.yml', 'compose.yaml', '.dockerignore', '.env.example',
              'ARCHITECTURE.md', 'STATUS.md', 'ROADMAP.md', 'SECURITY.md',
              'CHANGELOG.md', 'AUDIT.md'}
EXCLUDED = {'.git', '.github', 'data', 'backups', 'node_modules', 'target',
            'cache', '.cache', '__pycache__', 'versions', 'test', 'tests'}
COMMIT = re.compile(r'(?:[0-9a-f]{40}|[0-9a-f]{64})\Z')
SHA256 = re.compile(r'[0-9a-f]{64}\Z')


class ReleaseError(ValueError):
    pass


def safe_path(name):
    if not isinstance(name, str):
        return False
    try:
        length = len(name.encode('utf8'))
    except UnicodeError:
        return False
    if (not name or length > 255 or name.startswith('/') or '\\' in name
            or any(ord(char) < 32 or ord(char) == 127 for char in name)):
        return False
    return all(part not in {'', '.', '..'} for part in name.split('/'))


def selected(name):
    if not safe_path(name):
        return False
    parts = name.split('/')
    if any(part in EXCLUDED for part in parts):
        return False
    if name != '.env.example' and any(part.casefold().endswith('.env') or part.casefold().startswith('.env.') for part in parts):
        return False
    return name in ROOT_FILES or (len(parts) > 1 and parts[0] in ROOTS)


def git_args(repo, *args):
    return ['git', '-C', str(repo), '--no-replace-objects', *args]


def git_env():
    # --repo must select the object database. Inherited Git selectors/config,
    # alternate object stores, namespaces and trace destinations must not turn
    # an offline release operation into a different repository or side effect.
    clean = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    return {**clean, 'GIT_NO_LAZY_FETCH': '1', 'GIT_TERMINAL_PROMPT': '0',
            'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': os.devnull,
            'GIT_OPTIONAL_LOCKS': '0', 'GIT_NO_REPLACE_OBJECTS': '1'}


def git_result(repo, *args):
    result = subprocess.run(git_args(repo, *args), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env=git_env(), check=False)
    if result.returncode:
        raise ReleaseError('Git revision is unavailable')
    return result.stdout


class Objects:
    def __init__(self, repo):
        self.process = subprocess.Popen(git_args(repo, 'cat-file', '--batch'),
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                        stderr=subprocess.DEVNULL, env=git_env())

    def blob(self, oid, size):
        self.process.stdin.write((oid + '\n').encode('ascii'))
        self.process.stdin.flush()
        header = self.process.stdout.readline(200).decode('ascii').strip().split()
        if header != [oid, 'blob', str(size)]:
            raise ReleaseError('Git blob metadata mismatch')
        return Blob(self.process.stdout, oid, size)

    def close(self):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdout.close()


class Blob:
    def __init__(self, source, oid, size):
        self.source, self.oid, self.remaining = source, oid, size
        self.digest = hashlib.sha256()
        self.git_digest = hashlib.new('sha1' if len(oid) == 40 else 'sha256')
        self.git_digest.update(f'blob {size}\0'.encode('ascii'))
        self.finished = False

    def read(self, size=-1):
        size = min(self.remaining, CHUNK if size < 0 else size)
        data = self.source.read(size)
        if len(data) != size:
            raise ReleaseError('Truncated Git blob')
        self.remaining -= size
        self.digest.update(data)
        self.git_digest.update(data)
        return data

    def finish(self):
        if self.finished or self.remaining or self.source.read(1) != b'\n':
            raise ReleaseError('Incomplete Git blob')
        self.finished = True
        if self.git_digest.hexdigest() != self.oid:
            raise ReleaseError('Git blob identity mismatch')
        return self.digest.hexdigest()


def tree(repo, commit):
    process = subprocess.Popen(git_args(repo, 'ls-tree', '-r', '-z', '--long', '--full-tree', commit),
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=git_env())
    files, buffer, scanned, total = [], b'', 0, 0
    try:
        while chunk := process.stdout.read(CHUNK):
            buffer += chunk
            while b'\0' in buffer:
                record, buffer = buffer.split(b'\0', 1)
                scanned += 1
                if scanned > 100000 or len(record) > 8192:
                    raise ReleaseError('Git tree exceeds its limit')
                metadata, path = record.split(b'\t', 1)
                name = path.decode('utf8')
                if not selected(name):
                    # Reject malformed names in deployment roots rather than
                    # quietly produce an incomplete source release.
                    if name.split('/', 1)[0] in ROOTS and not safe_path(name):
                        raise ReleaseError('Unsafe deployment path')
                    continue
                mode, kind, oid, size_text = metadata.decode('ascii').split()
                if mode not in {'100644', '100755'} or kind != 'blob':
                    raise ReleaseError('Source release forbids links and special objects')
                size = int(size_text)
                total += size
                if not 0 <= size <= MAX_FILE or total > MAX_TOTAL or len(files) >= MAX_FILES:
                    raise ReleaseError('Source release exceeds its limits')
                files.append({'path': name, 'size': size, 'mode': int(mode[-3:], 8), '_oid': oid})
            if len(buffer) > 8192:
                raise ReleaseError('Git path exceeds its limit')
        if buffer or process.wait() or not files:
            raise ReleaseError('Incomplete or empty deployment tree')
    finally:
        process.stdout.close()
        if process.poll() is None:
            process.kill()
            process.wait()
    return sorted(files, key=lambda item: item['path'])


def info(name, size, mode):
    member = tarfile.TarInfo(name)
    member.size, member.mode = size, mode
    member.uid = member.gid = member.mtime = 0
    member.uname = member.gname = ''
    return member


def create(repo, ref, output):
    repo, output = pathlib.Path(repo), pathlib.Path(output).absolute()
    commit = git_result(repo, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').decode('ascii').strip()
    if not COMMIT.fullmatch(commit):
        raise ReleaseError('Expected a full immutable commit')
    files = tree(repo, commit)
    objects = Objects(repo)
    temporary = None
    try:
        for item in files:
            blob = objects.blob(item['_oid'], item['size'])
            while blob.remaining:
                blob.read(CHUNK)
            item['sha256'] = blob.finish()
        manifest = {'format': FORMAT, 'commit': commit,
                    'files': [{k: v for k, v in item.items() if k != '_oid'} for item in files]}
        payload = (json.dumps(manifest, sort_keys=True, separators=(',', ':'), ensure_ascii=True) + '\n').encode('utf8')
        if len(payload) > MAX_MANIFEST:
            raise ReleaseError('Release manifest exceeds its limit')
        if output.parent.resolve() != output.parent or output.exists() or output.is_symlink():
            raise ReleaseError('Output must be a new file under a real directory')
        descriptor, temporary = tempfile.mkstemp(prefix='.release-partial-', dir=output.parent)
        with os.fdopen(descriptor, 'wb') as target:
            with gzip.GzipFile(filename='', mode='wb', compresslevel=9, fileobj=target, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w|', format=tarfile.USTAR_FORMAT) as archive:
                    archive.addfile(info(MANIFEST, len(payload), 0o644), io.BytesIO(payload))
                    for item in files:
                        blob = objects.blob(item['_oid'], item['size'])
                        archive.addfile(info(item['path'], item['size'], item['mode']), blob)
                        if blob.finish() != item['sha256']:
                            raise ReleaseError('Git blob changed during packaging')
            target.flush()
            os.fsync(target.fileno())
        result = verify(temporary, commit)
        # Atomic publish without overwriting an operator's file.
        os.link(temporary, output, follow_symlinks=False)
        return result
    finally:
        objects.close()
        if temporary is not None:
            pathlib.Path(temporary).unlink(missing_ok=True)


class GzipReader:
    """One gzip member only, bounded decompression and compressed-stream digest."""
    def __init__(self, source):
        self.source, self.decoder = source, zlib.decompressobj(16 + zlib.MAX_WBITS)
        self.pending, self.buffer, self.done, self.total = b'', b'', False, 0
        self.digest = hashlib.sha256()

    def read(self, size):
        if size < 0 or size > MAX_MANIFEST:
            raise ReleaseError('Unbounded archive read')
        while len(self.buffer) < size and not self.done:
            chunk = self.pending
            if not chunk:
                chunk = self.source.read(CHUNK)
                self.digest.update(chunk)
                if not chunk:
                    raise ReleaseError('Truncated gzip stream')
            try:
                data = self.decoder.decompress(chunk, min(CHUNK, size - len(self.buffer)))
            except zlib.error as error:
                raise ReleaseError('Invalid gzip stream') from error
            self.pending = self.decoder.unconsumed_tail
            self.total += len(data)
            if self.total > MAX_ARCHIVE:
                raise ReleaseError('Decompressed archive exceeds its limit')
            self.buffer += data
            if self.decoder.eof:
                if self.decoder.unused_data or self.source.read(1):
                    raise ReleaseError('Trailing compressed data is forbidden')
                self.done = True
        result, self.buffer = self.buffer[:size], self.buffer[size:]
        return result


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ReleaseError('Duplicate manifest key')
        result[key] = value
    return result


def parse_manifest(data, expected_commit):
    try:
        manifest = json.loads(data, object_pairs_hook=unique_object)
    except (UnicodeError, json.JSONDecodeError, RecursionError) as error:
        raise ReleaseError('Invalid release manifest') from error
    if (not isinstance(manifest, dict) or set(manifest) != {'format', 'commit', 'files'}
            or type(manifest['format']) is not int or manifest['format'] != FORMAT
            or not isinstance(manifest['commit'], str) or not COMMIT.fullmatch(manifest['commit'])
            or (expected_commit is not None and manifest['commit'] != expected_commit)):
        raise ReleaseError('Release provenance mismatch')
    files = manifest['files']
    if not isinstance(files, list) or not 1 <= len(files) <= MAX_FILES:
        raise ReleaseError('Invalid release file count')
    previous, total = '', 0
    for item in files:
        if (not isinstance(item, dict) or set(item) != {'path', 'size', 'mode', 'sha256'}
                or not selected(item.get('path')) or item['path'] <= previous
                or type(item['size']) is not int or not 0 <= item['size'] <= MAX_FILE
                or type(item['mode']) is not int or item['mode'] not in {0o644, 0o755}
                or not isinstance(item['sha256'], str) or not SHA256.fullmatch(item['sha256'])):
            raise ReleaseError('Invalid release file metadata')
        previous = item['path']
        total += item['size']
        if total > MAX_TOTAL:
            raise ReleaseError('Release payload exceeds its limit')
    return manifest


def read_exact(stream, size):
    chunks = []
    remaining = size
    while remaining:
        data = stream.read(min(CHUNK, remaining))
        if not data:
            raise ReleaseError('Truncated source archive')
        chunks.append(data)
        remaining -= len(data)
    return b''.join(chunks)


def canonical_header(header):
    # Parse only the fixed 512-byte header. TarFile.next() must not inspect
    # untrusted PAX/GNU extensions: it can allocate their declared bodies before
    # a caller gets a chance to reject the member type or size.
    try:
        member = tarfile.TarInfo.frombuf(header, encoding='utf8', errors='strict')
    except (tarfile.HeaderError, UnicodeError, ValueError) as error:
        raise ReleaseError('Invalid source archive header') from error
    if (member.type != tarfile.REGTYPE or member.linkname
            or member.uid != 0 or member.gid != 0 or member.uname or member.gname
            or member.mtime != 0 or member.devmajor or member.devminor
            or header[257:265] != b'ustar\x0000'):
        raise ReleaseError('Noncanonical archive metadata or entry type')
    try:
        canonical = member.tobuf(format=tarfile.USTAR_FORMAT, encoding='utf8', errors='strict')
    except (ValueError, UnicodeError) as error:
        raise ReleaseError('Noncanonical archive header') from error
    if canonical != header:
        raise ReleaseError('Noncanonical archive header')
    return member


def read_padding(stream, size):
    padding = (-size) % 512
    if padding and read_exact(stream, padding).strip(b'\0'):
        raise ReleaseError('Nonzero source file padding')


def verify(path, expected_commit=None, expected_sha256=None):
    if expected_commit is not None and not COMMIT.fullmatch(expected_commit):
        raise ReleaseError('Expected commit must be a full immutable identifier')
    if expected_sha256 is not None and not SHA256.fullmatch(expected_sha256):
        raise ReleaseError('Expected archive digest must be SHA-256')
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, 'rb') as source:
        meta = os.fstat(source.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_size > MAX_ARCHIVE:
            raise ReleaseError('Release archive must be a bounded regular file')
        stream = GzipReader(source)
        first = canonical_header(read_exact(stream, 512))
        if first.name != MANIFEST or first.mode != 0o644 or not 0 < first.size <= MAX_MANIFEST:
            raise ReleaseError('Invalid release manifest entry')
        manifest = parse_manifest(read_exact(stream, first.size), expected_commit)
        read_padding(stream, first.size)
        for item in manifest['files']:
            member = canonical_header(read_exact(stream, 512))
            if member.name != item['path'] or member.size != item['size'] or member.mode != item['mode']:
                raise ReleaseError('Archive differs from its manifest')
            digest = hashlib.sha256()
            remaining = member.size
            while remaining:
                data = stream.read(min(CHUNK, remaining))
                if not data:
                    raise ReleaseError('Truncated release file')
                remaining -= len(data)
                digest.update(data)
            if digest.hexdigest() != item['sha256']:
                raise ReleaseError('Release file checksum mismatch')
            read_padding(stream, member.size)
        # Exactly two mandatory zero records terminate tar. Remaining optional
        # record padding is bounded and may contain only zeros. Nothing is
        # interpreted as another archive, extension record or hidden payload.
        if read_exact(stream, 512) != bytes(512) or read_exact(stream, 512) != bytes(512):
            raise ReleaseError('Missing tar terminator or unexpected release entry')
        padding = 0
        while chunk := stream.read(CHUNK):
            padding += len(chunk)
            if chunk.strip(b'\0') or padding > 10240:
                raise ReleaseError('Trailing archive data is forbidden')
        if expected_sha256 is not None and stream.digest.hexdigest() != expected_sha256:
            raise ReleaseError('Archive differs from its trusted digest')
        return {'format': FORMAT, 'commit': manifest['commit'], 'files': len(manifest['files']),
                'bytes': sum(item['size'] for item in manifest['files']),
                'archive_sha256': stream.digest.hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    build = commands.add_parser('create')
    build.add_argument('--repo', type=pathlib.Path, required=True)
    build.add_argument('--ref', required=True)
    build.add_argument('--output', type=pathlib.Path, required=True)
    check = commands.add_parser('verify')
    check.add_argument('archive', type=pathlib.Path)
    check.add_argument('--expected-commit')
    check.add_argument('--expected-sha256', help='Archive SHA-256 obtained through a trusted channel')
    args = parser.parse_args()
    try:
        result = create(args.repo, args.ref, args.output) if args.command == 'create' else verify(args.archive, args.expected_commit, args.expected_sha256)
    except (ReleaseError, OSError, UnicodeError, ValueError, BrokenPipeError) as error:
        parser.exit(1, f'Release operation refused: {error}\n')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    main()
