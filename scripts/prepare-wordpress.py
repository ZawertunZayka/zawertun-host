#!/usr/bin/env python3
"""Stage a pinned Polish WordPress ZIP for an offline PHP image build."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import stat
import tempfile
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
DIRECTORY = ROOT / 'docker/php/wordpress'
DIGEST, FILENAME = (DIRECTORY / 'SHA256SUMS').read_text('ascii').split()
if not re.fullmatch(r'wordpress-[0-9.]+-pl_PL\.zip', FILENAME) or not re.fullmatch('[a-f0-9]{64}', DIGEST):
    raise ValueError('Invalid package pin')
URL = 'https://pl.wordpress.org/' + FILENAME
MAX_BYTES = 64 * 1024**2


def copy_checked(source, dest=None):
    checksum = hashlib.sha256()
    total = 0
    while True:
        chunk = source.read(256 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > MAX_BYTES:
            raise ValueError('WordPress package too large')
        checksum.update(chunk)
        if dest is not None:
            dest.write(chunk)
    if checksum.hexdigest() != DIGEST:
        raise ValueError('WordPress SHA-256 mismatch')


def stage(directory, source=None, download=False):
    target = directory / FILENAME
    if target.is_symlink() or (target.exists() and not stat.S_ISREG(target.stat().st_mode)):
        raise ValueError('Unsafe cache entry')
    if source is None and target.exists():
        with target.open('rb') as current:
            copy_checked(current)
        return
    if source is None and not download:
        raise ValueError('Missing WordPress ZIP. Run scripts/prepare-wordpress.py --source FILE or --download before building.')
    if source is not None and (source.is_symlink() or not source.is_file()):
        raise ValueError('Expected a regular ZIP file')
    with (source.open('rb') if source is not None else urlopen(URL, timeout=180)) as stream:
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as out:
            temporary = Path(out.name)
            try:
                copy_checked(stream, out)
                out.flush()
                os.fsync(out.fileno())
                os.replace(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)


def enabled(path):
    if not path.exists():
        return False
    matches = [line.strip() for line in path.read_text().splitlines()
               if re.match(r'^\s*(?:export\s+)?WORDPRESS_ENABLED\b', line)]
    if not matches:
        return False
    if len(matches) != 1 or matches[0] not in ('WORDPRESS_ENABLED=true', 'WORDPRESS_ENABLED=false'):
        raise ValueError('Expected one WORDPRESS_ENABLED=true or WORDPRESS_ENABLED=false')
    return matches[0].endswith('=true')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--download', action='store_true', help='Fetch once if the verified cache is absent')
    mode.add_argument('--source', type=Path, help='Import the pinned ZIP without network access')
    mode.add_argument('--build-flag', action='store_true', help='Read .env and verify enabled builds offline')
    args = parser.parse_args()
    try:
        if args.build_flag and not enabled(ROOT / '.env'):
            print('false')
        else:
            stage(DIRECTORY, args.source, args.download)
            print('true' if args.build_flag else 'Verified ' + FILENAME)
    except (OSError, ValueError) as error:
        raise SystemExit(str(error))
