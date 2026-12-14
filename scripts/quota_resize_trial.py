#!/usr/bin/env python3
"""Non-root ext4 rehearsal on a disposable copy. No mounts or live paths."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

INVENTORY = 'ext4-mtime-no-xattrs-v1'
MIB = 1024**2
TARGET = 512 * MIB
IMAGE = re.compile(r'account-images/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.img')


def check(stage, command):
    result = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=180, env={'PATH': '/usr/sbin:/usr/bin', 'LC_ALL': 'C'})
    if result.returncode:
        raise ValueError(f'{stage} failed ({result.returncode})')


def prepare_copy(image):
    # e2fsck may recreate the optional empty root /lost+found directory.
    # Never accept a generic repaired status, extra messages or unknown locale.
    with tempfile.TemporaryFile(dir=image.parent) as log:
        proc = subprocess.run(['/usr/sbin/e2fsck', '-fp', image], stdin=subprocess.DEVNULL,
                              stdout=log, stderr=subprocess.STDOUT, timeout=180,
                              env={'PATH': '/usr/sbin:/usr/bin', 'LC_ALL': 'C'})
        if proc.returncode == 0:
            return False
        log.seek(0)
        prefix = re.escape(os.fsencode(image)) + rb': '
        allowed = (prefix + rb'/lost[+]found not found[.] +CREATED[.]\n' + prefix +
                   rb'[0-9]+/[0-9]+ files [(][0-9.]+% non-contiguous[)], [0-9]+/[0-9]+ blocks\n')
        if proc.returncode != 1 or log.seek(0, 2) > 1024:
            raise ValueError('copy preparation failed')
        log.seek(0)
        if not re.fullmatch(allowed, log.read(1025)):
            raise ValueError('unrecognized copy adjustment')
    check('prepared copy check', ['/usr/sbin/e2fsck', '-fn', image])
    return True


def inspect_inode(image, command, inode, size=None):
    """Only numeric inode identifiers reach debugfs. No extraction to disk."""
    with tempfile.TemporaryFile(dir=image.parent) as log, subprocess.Popen(['/usr/sbin/debugfs', '-R', f'{command} <{inode}>', image],
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=log,
                          env={'PATH': '/usr/sbin:/usr/bin', 'LC_ALL': 'C'}) as proc:
        try:
            if size is None:
                output = proc.stdout.read(1024 * 1024 + 1)
                if len(output) > 1024 * 1024:
                    raise ValueError('directory listing exceeds limit')
            else:
                digest = hashlib.sha256()
                remaining = size
                while remaining:
                    block = proc.stdout.read(min(remaining, 65536))
                    if not block:
                        raise ValueError('short image read')
                    digest.update(block)
                    remaining -= len(block)
                if proc.stdout.read(1):
                    raise ValueError('long image read')
                output = digest.digest()
            status = proc.wait(timeout=10)
            log.seek(0)
            diagnostics = log.read(1025)
            if status or not re.fullmatch(rb'debugfs [^\n]{1,128}\n', diagnostics):
                raise ValueError('filesystem reader reported an error')
            return output
        finally:
            if proc.poll() is None:
                proc.kill()


def inode_times(image, numbers):
    """Read ext4 mtime including extra timestamp bits. Refuse unverified ACLs/xattrs."""
    ordered = sorted(numbers)
    result = {}
    for start in range(0, len(ordered), 64):
        batch = ordered[start:start + 64]
        commands = b''.join(b'stat <%d>\n' % n for n in batch)
        with tempfile.TemporaryFile(dir=image.parent) as output:
            proc = subprocess.run(['/usr/sbin/debugfs', '-f', '-', image], input=commands,
                                  stdout=output, stderr=subprocess.PIPE, timeout=15,
                                  env={'PATH': '/usr/sbin:/usr/bin', 'LC_ALL': 'C'})
            if (proc.returncode or output.tell() > 1024 * 1024 or
                    not re.fullmatch(rb'debugfs [^\n]{1,128}\n', proc.stderr)):
                raise ValueError('filesystem metadata reader failed')
            output.seek(0)
            prefix, *records = output.read().split(b'debugfs: ')
        if prefix or len(records) != len(batch):
            raise ValueError('incomplete inode metadata')
        for inode, record in zip(batch, records):
            stamp = re.findall(rb'^ *mtime: (0x[0-9a-f]{8}(?::[0-9a-f]{8})?) -- ', record, re.M)
            if (not record.startswith(b'stat <%d>\nInode: %d ' % (inode, inode))
                    or len(stamp) != 1 or b'\nFile ACL: 0\n' not in record
                    or b'Extended attributes:' in record):
                raise ValueError('unsupported inode metadata or extended attributes')
            result[inode] = stamp[0]
    return result


def fingerprint(image):
    """Compare paths, modes, numeric ownership, data and hardlink groups."""
    pending = [((), 2, 2)]
    entries, links, directories = {}, {}, {2}
    numbers = {(): 2}
    total = 0
    while pending:
        parent, current, previous = pending.pop()
        listing = inspect_inode(image, 'ls -p', current)
        dots = {}
        for line in listing.split(b'\n'):
            if not line or line == b'/0/000000/0/0//0/':
                continue
            match = re.fullmatch(rb'/([0-9]+)/([0-7]{6})/([0-9]+)/([0-9]+)/([^/\x00-\x1f]{1,255})/([0-9]*)/', line)
            if not match:
                raise ValueError('unsupported filesystem entry')
            number, mode, uid, gid, name, size = match.groups()
            inode = int(number)
            if name in (b'.', b'..'):
                if name in dots:
                    raise ValueError('duplicate directory reference')
                if not parent and name == b".":
                    entries[()] = (mode, uid, gid)
                dots[name] = inode
                continue
            path = parent + (name,)
            if inode < 11 or len(path) > 64 or len(entries) > 4096 or path in entries:
                raise ValueError('directory inventory limit or conflict')
            if parent == (b'lost+found',):
                raise ValueError('nonempty recovery directory')
            numbers[path] = inode
            metadata = (mode, uid, gid)
            if mode.startswith(b'04') and not size:
                if inode in directories or inode in links:
                    raise ValueError('directory alias')
                directories.add(inode)
                pending.append((path, inode, current))
                entries[path] = metadata
            elif mode.startswith(b'10') and size and inode not in directories:
                if inode not in links:
                    total += int(size)
                    if total > TARGET:
                        raise ValueError('logical file budget exceeded')
                    links[inode] = ([], inspect_inode(image, 'cat', inode, int(size)))
                paths, content = links[inode]
                paths.append(path)
                entries[path] = (metadata, size, content)
            else:
                raise ValueError('unsupported filesystem object')
        if dots != {b'.': current, b'..': previous}:
            raise ValueError('invalid directory references')
    groups = frozenset(frozenset(paths) for paths, _ in links.values())
    times = inode_times(image, directories | links.keys())
    return {path: (value, times[numbers[path]]) for path, value in entries.items()}, groups


def round_trip(active, candidate, original_digest, target_inventory):
    """Simulate offline file swaps in a private scratch directory only."""
    retained = active.parent / 'retained.img'
    parent = os.open(active.parent, os.O_DIRECTORY | os.O_RDONLY)
    try:
        def move(src, dst):
            if os.path.lexists(dst):
                raise ValueError('occupied trial destination')
            src.rename(dst)
            os.fsync(parent)

        with candidate.open('rb') as stream:
            os.fsync(stream.fileno())
        move(active, retained)
        move(candidate, active)
        if fingerprint(active) != target_inventory:
            raise ValueError('published trial inventory mismatch')
        move(active, candidate)
        move(retained, active)
        digest = hashlib.sha256()
        with active.open('rb') as stream:
            for chunk in iter(lambda: stream.read(MIB), b''):
                digest.update(chunk)
        if digest.digest() != original_digest:
            raise ValueError('rollback image digest mismatch')
        check('rollback check', ['/usr/sbin/e2fsck', '-fn', active])
    finally:
        os.close(parent)


def write_candidate(image, output):
    """Only a private, empty regular file pre-opened by the trusted caller."""
    fd = output.fileno()
    info = os.fstat(fd)
    if (os.geteuid() == 0 or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
            or info.st_size or stat.S_IMODE(info.st_mode) != 0o600 or output.tell() != 0):
        raise ValueError('unsafe candidate destination')
    digest = hashlib.sha256()
    os.posix_fallocate(fd, 0, TARGET)
    with image.open('rb') as source:
        for chunk in iter(lambda: source.read(MIB), b''):
            if output.write(chunk) != len(chunk):
                raise ValueError('incomplete candidate write')
            digest.update(chunk)
    output.flush()
    os.fsync(fd)
    if output.tell() != TARGET or os.fstat(fd).st_size != TARGET:
        raise ValueError('wrong candidate length')
    return digest.hexdigest()


def trial_image(source, size, directory, *, candidate=None, source_sha256=None):
    if not TARGET < size <= 4096 * MIB or size % MIB:
        raise ValueError('unsupported source capacity')
    reserve = 512 * MIB if candidate is None else TARGET + 5120 * MIB
    if shutil.disk_usage(directory).free < 2 * size + reserve:
        raise ValueError('insufficient staging space')
    with tempfile.TemporaryDirectory(dir=directory, prefix='quota-trial-') as work:
        image = Path(work) / 'copy.img'
        active = Path(work) / 'active.img'
        original = hashlib.sha256()
        remaining = size
        zero = bytes(MIB)
        with image.open('xb') as output, active.open('xb') as baseline:
            while remaining:
                block = source.read(MIB)
                if len(block) != MIB:
                    raise ValueError('truncated source')
                original.update(block)
                for stream in (output, baseline):
                    if block == zero:
                        stream.seek(MIB, os.SEEK_CUR)
                    else:
                        stream.write(block)
                remaining -= MIB
            for stream in (output, baseline):
                stream.truncate(size)
                stream.flush()
                os.fsync(stream.fileno())
        if source_sha256 is not None and original.hexdigest() != source_sha256:
            raise ValueError('source image digest mismatch')
        check('source check', ['/usr/sbin/e2fsck', '-fn', image])
        before, links = fingerprint(image)
        created = prepare_copy(image)
        check('resize', ['/usr/sbin/resize2fs', image, '512M'])
        if image.stat().st_size != TARGET:
            raise ValueError('unexpected image length')
        check('target check', ['/usr/sbin/e2fsck', '-fn', image])
        after, new_links = fingerprint(image)
        target_inventory = after.copy(), new_links
        if created and (b'lost+found',) not in before:
            if after.pop((b'lost+found',), (None,))[0] != (b'040700', b'0', b'0'):
                raise ValueError('unexpected recovery directory')
        if before != after or links != new_links:
            raise ValueError('content or metadata changed during rehearsal')
        round_trip(active, image, original.digest(), target_inventory)
        if candidate is not None:
            return dict(inventory=INVENTORY, source_sha256=original.hexdigest(),
                        candidate_sha256=write_candidate(image, candidate),
                        entries_verified=len(before) - 1, source_mib=size // MIB, target_mib=TARGET // MIB,
                        image_rollback_verified=True, lost_found_created=created)
        return {'image_rollback_verified': True, 'entries_verified': len(before) - 1, 'source_mib': size // MIB, 'trial_mib': TARGET // MIB, 'clean': True, 'lost_found_created': created}


def rehearse(stream, expected, directory, *, candidate=None):
    if os.geteuid() == 0:
        raise ValueError('use a separate unprivileged user')
    info = os.fstat(stream.fileno())
    if not stat.S_ISREG(info.st_mode) or info.st_size > 8 * 1024 * MIB or not re.fullmatch('[a-f0-9]{64}', expected):
        raise ValueError('expected a bounded backup and digest')
    stream.seek(0)
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(MIB), b''):
        digest.update(chunk)
    if digest.hexdigest() != expected:
        raise ValueError('backup digest mismatch')
    stream.seek(0)
    images = []
    seen = set()
    total = 0
    with tarfile.open(fileobj=stream, mode='r:gz') as archive:
        for index, member in enumerate(archive):
            total += member.size
            if index >= 4096 or total > 16 * 1024 * MIB or member.size < 0:
                raise ValueError('trial archive limits exceeded')
            if member.isdir() and member.name == 'account-images':
                continue
            if member.name.split('/')[0] != 'account-images':
                continue
            if not IMAGE.fullmatch(member.name) or not member.isfile() or member.name in seen:
                raise ValueError('unexpected account image')
            seen.add(member.name)
            if candidate is None:
                with archive.extractfile(member) as source:
                    images.append(trial_image(source, member.size, directory))
            else:
                images.append(member)
        if candidate is not None:
            if len(images) != 1:
                raise ValueError('single pool backup required')
            member = images[0]
            with archive.extractfile(member) as source:
                images = [trial_image(source, member.size, directory, candidate=candidate)]
    end = os.fstat(stream.fileno())
    if not images or (end.st_size, end.st_ctime_ns) != (info.st_size, info.st_ctime_ns):
        raise ValueError('empty or changed backup')
    return {'images': images, 'trial_only': True, 'ready_for_migration': False}


if __name__ == '__main__':
    try:
        if len(sys.argv) == 3 and sys.argv[1] in ('--from-backup', '--from-image'):
            stream, expected = sys.stdin.buffer, sys.argv[2]
            if os.geteuid() == 0 or not re.fullmatch('[a-f0-9]{64}', expected):
                raise ValueError('unprivileged worker and reviewed digest required')
            if sys.argv[1] == '--from-backup':
                result = rehearse(stream, expected, '/var/tmp', candidate=sys.stdout.buffer)['images'][0]
            else:
                info = os.fstat(stream.fileno())
                if not stat.S_ISREG(info.st_mode) or stream.tell() != 0:
                    raise ValueError('detached source file required')
                result = trial_image(stream, info.st_size, '/var/tmp', candidate=sys.stdout.buffer,
                                     source_sha256=expected)
                if info.st_ctime_ns != os.fstat(stream.fileno()).st_ctime_ns:
                    raise ValueError('source changed')
            print(json.dumps(result), file=sys.stderr)
            sys.exit(0)
        if len(sys.argv) != 2:
            raise ValueError('expected SHA-256 argument and redirected account-storage.tar.gz')
        print(json.dumps(rehearse(sys.stdin.buffer, sys.argv[1], '/var/tmp')))
    except ValueError as exc:
        sys.exit(str(exc))
    except (OSError, EOFError, tarfile.TarError, subprocess.SubprocessError):
        sys.exit('quota trial interrupted or invalid archive')
