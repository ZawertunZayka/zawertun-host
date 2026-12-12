#!/usr/bin/env python3
"""Hosted disposable-CI copy/shrink experiment, NEVER a production migrator.

Upstream e2fsprogs manuals require unmounted shrink and filesystem shrink before
backing-file truncation. e2fsck exit 1 means repaired, not a clean final check.
https://man7.org/linux/man-pages/man8/resize2fs.8.html
https://man7.org/linux/man-pages/man8/e2fsck.8.html
"""
import hashlib
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from shared_account_pool import require_lab, command, digest
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
from shared_account_storage import tree_sha, sync_directory, MIB
from storage import create_image, mount_image


def run(*args, accepted=(0,)):
    result = subprocess.run(args, capture_output=True, timeout=120,
                            env={**os.environ, 'LC_ALL': 'C'})
    if result.returncode not in accepted:
        raise RuntimeError('Disposable filesystem operation failed')
    return result


def fsck(image):
    run('e2fsck', '-p', '-f', str(image), accepted=(0, 1))
    run('e2fsck', '-f', '-n', str(image))


def parse_geometry(output, target_bytes):
    if not isinstance(output, bytes) or b'\0' in output or len(output) > 32768 or type(target_bytes) is not int or target_bytes <= 0:
        raise ValueError('Invalid bounded filesystem geometry')
    values = {}
    for key in ('Block count', 'Block size'):
        lines = re.findall(rb'^' + key.encode() + rb':[^\n]*$', output, re.M)
        match = re.fullmatch(key.encode() + rb':[ \t]*([1-9][0-9]*)[ \t]*\r?', lines[0]) if len(lines) == 1 else None
        if match is None or not 0 < int(match[1]) <= 2**40:
            raise ValueError('Ambiguous filesystem geometry')
        values[key] = int(match[1])
    block_size = values['Block size']
    if block_size < 1024 or block_size > 65536 or block_size & (block_size - 1):
        raise ValueError('Unsupported filesystem block size')
    filesystem_bytes = values['Block count'] * block_size
    if filesystem_bytes > target_bytes:
        raise ValueError('Filesystem exceeds target; refusing truncation')
    return filesystem_bytes


def clone(source, destination):
    fingerprint = hashlib.sha256()
    with source.open('rb') as src, destination.open('xb') as dst:
        os.fchmod(dst.fileno(), 0o600)
        for chunk in iter(lambda: src.read(MIB), b''):
            fingerprint.update(chunk)
            dst.write(chunk)
        dst.flush()
        os.fsync(dst.fileno())
    sync_directory(destination.parent)
    if digest(destination) != fingerprint.hexdigest() or digest(source) != fingerprint.hexdigest():
        raise RuntimeError('Streaming copy integrity failed')


def verify_projects(mount, records):
    for name, record in records.items():
        leaf = mount / name
        assert tree_sha(leaf) == record['tree']
        info = leaf.stat()
        assert (info.st_uid, info.st_gid, info.st_mode & 0o7777) == record['attributes']
        assert os.getxattr(leaf, 'user.shrink-lab') == record['xattr']
        assert os.getxattr(leaf / 'index.html', 'user.file-lab') == b'file attributes'
        assert (leaf / 'index.html').stat().st_ino == (leaf / 'hardlink').stat().st_ino
        assert (leaf / 'index.html').stat().st_nlink == 2
        assert os.readlink(leaf / 'symlink') == 'index.html'


def main():
    require_lab()
    for tool in ('e2fsck', 'resize2fs', 'dumpe2fs'):
        if shutil.which(tool) is None:
            raise SystemExit('Disposable shrink tool unavailable')
    os.umask(0o077)
    root = pathlib.Path(tempfile.mkdtemp(prefix='zh-copy-shrink-lab-'))
    mount = root / 'mounted'
    mount.mkdir(mode=0o700)
    source, staged, nofit = (root / name for name in ('original.img', 'staging.img', 'no-fit.img'))
    try:
        create_image(source, 1200 * MIB)
        source.chmod(0o600)
        mount_image(source, mount, noatime=True)
        records = {}
        for uid in (23001, 23002):
            name = str(uuid.uuid4())
            leaf = mount / name
            leaf.mkdir(mode=0o750)
            data = (f'project-{uid}\n'.encode() * 65536)
            (leaf / 'index.html').write_bytes(data)
            os.chown(leaf / 'index.html', uid, uid)
            (leaf / 'index.html').chmod(0o640)
            os.link(leaf / 'index.html', leaf / 'hardlink')
            os.symlink('index.html', leaf / 'symlink')
            os.lchown(leaf / 'symlink', uid, uid)
            os.chown(leaf, uid, uid)
            os.setxattr(leaf, 'user.shrink-lab', str(uid).encode())
            os.setxattr(leaf / 'index.html', 'user.file-lab', b'file attributes')
            with (leaf / 'index.html').open('rb') as stream:
                os.fsync(stream.fileno())
            sync_directory(leaf)
            info = leaf.stat()
            records[name] = {'tree': tree_sha(leaf), 'attributes': (info.st_uid, info.st_gid, info.st_mode & 0o7777), 'xattr': str(uid).encode()}
        sync_directory(mount)
        command('umount', str(mount))
        original_hash = digest(source)
        clone(source, staged)
        fsck(staged)
        run('resize2fs', str(staged), '512M')  # No -f override of safety checks.
        # This safety check must run even with Python assertions disabled.
        filesystem_bytes = parse_geometry(run('dumpe2fs', '-h', str(staged)).stdout, 512 * MIB)
        if filesystem_bytes != 512 * MIB:
            raise RuntimeError('Unexpected resized filesystem capacity')
        with staged.open('r+b') as stream:
            stream.truncate(512 * MIB)  # Only after checked filesystem shrink.
            stream.flush()
            os.fsync(stream.fileno())
        fsck(staged)
        assert staged.stat().st_size == 512 * MIB
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(staged), str(mount))
        verify_projects(mount, records)
        command('umount', str(mount))
        assert digest(source) == original_hash
        # A separate copied fixture has real allocated data exceeding target.
        clone(source, nofit)
        mount_image(nofit, mount, noatime=True)
        with (mount / 'too-large').open('xb') as stream:
            for _ in range(600):
                stream.write(b'x' * MIB)
            stream.flush()
            os.fsync(stream.fileno())
        usage = os.statvfs(mount)
        assert (usage.f_blocks - usage.f_bfree) * usage.f_frsize > 512 * MIB
        command('umount', str(mount))
        fsck(nofit)
        refused = run('resize2fs', str(nofit), '512M', accepted=(0, 1))
        assert refused.returncode != 0, 'Oversized fixture unexpectedly shrank'
        assert nofit.stat().st_size == 1200 * MIB
        fsck(nofit)
        assert digest(source) == original_hash
        # Read-only/no-journal-replay restore proof leaves original byte-identical.
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(source), str(mount))
        verify_projects(mount, records)
        command('umount', str(mount))
        assert digest(source) == original_hash
        print('offline_copy_shrink_1200_to_512=true two_project_uids=true content_attributes_hardlinks=true original_sha256_unchanged=true readonly_rollback=true oversized_refused=true inode_numbers_guaranteed=false production_ready=false')
    finally:
        targets = [line.split()[4] for line in pathlib.Path('/proc/self/mountinfo').read_text().splitlines() if line.split()[4].startswith(str(root) + '/')]
        failed = False
        for target in sorted(targets, key=lambda value: -value.count('/')):
            try:
                command('umount', target)
            except Exception:
                failed = True
        if failed:
            raise RuntimeError('Lab mount remains; refusing recursive cleanup')
        for image in (source, staged, nofit):
            if image.exists() and run('losetup', '-j', str(image)).stdout.strip():
                raise RuntimeError('Lab loop remains; refusing image cleanup')
        shutil.rmtree(root)


if __name__ == '__main__':
    main()
