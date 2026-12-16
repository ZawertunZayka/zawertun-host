#!/usr/bin/env python3
"""Hosted disposable-CI copy/shrink experiment, NEVER a production migrator.

Upstream e2fsprogs manuals require unmounted shrink and filesystem shrink before
backing-file truncation. e2fsck exit 1 means repaired, not a clean final check.
https://man7.org/linux/man-pages/man8/resize2fs.8.html
https://man7.org/linux/man-pages/man8/e2fsck.8.html
"""
import hashlib
import json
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
from account_quota_journal import QuotaJournal
import storage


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
        # Exercise the durable intent on real root-owned files. An abrupt writer
        # exit must leave a broker fence and release kernel locks for inspection.
        meta = root / 'account-meta'
        meta.mkdir(mode=0o700)
        for lock in (root / '.storage-service.lock', meta / '.writer.lock'):
            lock.write_bytes(b'')
            lock.chmod(0o600)
        owner, old_generation = str(uuid.uuid4()), str(uuid.uuid4())
        manifest = meta / (owner + '.json')
        manifest.write_text(json.dumps({'owner': owner, 'generation': old_generation,
            'quota_mib': 1200, 'state': 'ready',
            'projects': {name: {'uid': value['attributes'][0], 'state': 'ready'} for name, value in records.items()}}))
        manifest.chmod(0o600)
        intent = {'format': 'account-quota-copy-v1', 'transaction': str(uuid.uuid4()),
                  'owner': owner, 'old_generation': old_generation, 'new_generation': str(uuid.uuid4()),
                  'source_mib': 1200, 'target_mib': 512, 'source_sha256': original_hash,
                  'source_manifest_sha256': digest(manifest), 'candidate_sha256': None,
                  'phase': 'copying', 'aborted': False}
        child = "import json,os,sys;from account_quota_journal import QuotaJournal\nwith QuotaJournal(sys.argv[1]) as j:\n j.begin(json.load(sys.stdin));os._exit(23)"
        journal_env = {**os.environ, 'PYTHONPATH': str(pathlib.Path(__file__).resolve().parents[1] / 'scripts')}
        interrupted = subprocess.run([sys.executable, '-c', child, str(root)],
            input=json.dumps(intent).encode(), env=journal_env, capture_output=True, timeout=15)
        if interrupted.returncode != 23:
            raise RuntimeError('Abrupt journal writer fixture failed')
        with QuotaJournal(root) as journal:
            assert journal.read() == intent
        previous_base = storage.BASE
        try:
            storage.BASE = root
            assert storage.migration_pending()
        finally:
            storage.BASE = previous_base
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
        with QuotaJournal(root) as journal:
            verified = journal.transition(intent['transaction'], 'copying', old_generation,
                                          'verified', candidate_sha256=digest(staged))
        child = "import json,sys;from account_quota_journal import QuotaJournal\nwith QuotaJournal(sys.argv[1]) as j:\n assert j.read()==json.load(sys.stdin)"
        subprocess.run([sys.executable, '-c', child, str(root)], input=json.dumps(verified).encode(),
                       env=journal_env, check=True, timeout=15)
        # Emulate an interrupted atomic journal replacement. Inspection refuses
        # uncertain state, retaining both pending and partial temporary files.
        temporary = root / '.account-quota.next'
        with temporary.open('xb') as stream:
            stream.write(b'{')
            stream.flush()
            os.fsync(stream.fileno())
        sync_directory(root)
        with QuotaJournal(root) as journal:
            try:
                journal.read()
            except ValueError:
                pass
            else:
                raise RuntimeError('Interrupted journal unexpectedly accepted')
        assert (root / '.account-migration.pending').is_file() and temporary.read_bytes() == b'{'
        # A separate copied fixture has real allocated data exceeding target.
        clone(source, nofit)
        mount_image(nofit, mount, noatime=True)
        with (mount / 'too-large').open('xb') as stream:
            for _ in range(600):
                stream.write(b'x' * MIB)
            stream.flush()
            os.fsync(stream.fileno())
        oversized_size = (mount / 'too-large').stat().st_size
        oversized_hash = digest(mount / 'too-large')
        assert oversized_size == 600 * MIB
        usage = os.statvfs(mount)
        assert (usage.f_blocks - usage.f_bfree) * usage.f_frsize > 512 * MIB
        command('umount', str(mount))
        fsck(nofit)
        refused = run('resize2fs', str(nofit), '512M', accepted=(0, 1))
        assert refused.returncode != 0, 'Oversized fixture unexpectedly shrank'
        assert nofit.stat().st_size == 1200 * MIB
        fsck(nofit)
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(nofit), str(mount))
        verify_projects(mount, records)
        assert (mount / 'too-large').stat().st_size == oversized_size
        assert digest(mount / 'too-large') == oversized_hash
        command('umount', str(mount))
        assert digest(source) == original_hash
        # Read-only/no-journal-replay restore proof leaves original byte-identical.
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(source), str(mount))
        verify_projects(mount, records)
        command('umount', str(mount))
        assert digest(source) == original_hash
        from account_quota_publish_lab import run_publication_trial, run_worker_trial
        run_publication_trial(root, source, staged, records)
        separate = root / 'interrupted'
        separate.mkdir(mode=0o700)
        run_publication_trial(separate, source, staged, records, interrupted=True)
        cancellation = root / 'pre-commit'
        cancellation.mkdir(mode=0o700)
        run_publication_trial(cancellation, source, staged, records, cancel=True)
        run_worker_trial(root)
        print('journal_abrupt_exit_fenced=true journal_verified_reopen=true journal_interruption_refused=true offline_copy_shrink_1200_to_512=true two_project_uids=true content_attributes_hardlinks=true original_sha256_unchanged=true readonly_rollback=true oversized_refused=true oversized_content_preserved=true inode_numbers_guaranteed=false production_ready=false')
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
        publication_images = list((root / 'publication' / 'data' / 'account-images').glob('*.img'))
        for image in [source, staged, nofit, *publication_images]:
            if image.exists() and run('losetup', '-j', str(image)).stdout.strip():
                raise RuntimeError('Lab loop remains; refusing image cleanup')
        shutil.rmtree(root)


if __name__ == '__main__':
    main()
