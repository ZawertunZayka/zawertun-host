#!/usr/bin/env python3
"""Hosted-only publication crash fixture; no platform image or service changes."""
import json
import os
import pathlib
import stat
import subprocess
import sys
import uuid
from shared_account_pool import require_lab, command, digest
from account_pool_shrink_lab import clone, verify_projects
from account_quota_journal import BatchJournal, QuotaJournal
from account_quota_publication import Publication


def run_publication_trial(root, source, staged, records):
    require_lab()
    base = root / 'publication'
    base.mkdir(mode=0o700)
    images, meta = base / 'account-images', base / 'account-meta'
    images.mkdir(mode=0o700)
    meta.mkdir(mode=0o700)
    for lock in (base / '.storage-service.lock', meta / '.writer.lock'):
        lock.write_bytes(b'')
        lock.chmod(0o600)
    # The real global guard is used on the disposable runner. Never replace or
    # chmod an existing lock. Keep the empty coordination file after this trial;
    # unlinking a lock path could defeat another process's acquired lock.
    lock_path = '/run/zawertun-backup.lock'
    try:
        descriptor = os.open(lock_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    except FileExistsError:
        descriptor = os.open(lock_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600:
            raise RuntimeError('Unsafe disposable backup lock')
    finally:
        os.close(descriptor)
    owner, transaction, old_generation, new_generation = (str(uuid.uuid4()) for _ in range(4))
    active = images / (owner + '.img')
    candidate = images / ('.quota-' + transaction + '.img')
    retained = images / ('.quota-old-' + transaction + '.img')
    clone(source, active)
    clone(staged, candidate)
    metadata = meta / (owner + '.json')
    original_manifest = {'owner': owner, 'generation': old_generation, 'quota_mib': 1200, 'state': 'ready',
                         'projects': {name: {'uid': value['attributes'][0], 'state': 'ready'} for name, value in records.items()}}
    old_raw = json.dumps(original_manifest).encode()
    with metadata.open('xb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(old_raw)
        stream.flush()
        os.fsync(stream.fileno())
    descriptor = os.open(meta, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    original_hash, candidate_hash = digest(active), digest(candidate)
    intent = {'format': 'account-quota-copy-v1', 'transaction': transaction, 'owner': owner,
              'old_generation': old_generation, 'new_generation': new_generation,
              'source_mib': 1200, 'target_mib': 512, 'source_sha256': original_hash,
              'source_manifest_sha256': digest(metadata), 'candidate_sha256': None,
              'phase': 'copying', 'aborted': False}
    with QuotaJournal(base) as journal:
        journal.begin(intent)
        journal.transition(transaction, 'copying', old_generation, 'verified', candidate_sha256=candidate_hash)
    environment = {**os.environ, 'PYTHONPATH': str(pathlib.Path(__file__).resolve().parents[1] / 'scripts')}
    rename_child = '''import os,sys
import account_quota_publication as publication
real=publication.rename_noreplace
def abrupt(*args):
 real(*args)
 os._exit(23)
publication.rename_noreplace=abrupt
with publication.Publication(sys.argv[1]) as p:p.publish()
'''
    # Each child dies after the next image rename. It cannot run __exit__;
    # kernel lock release and fresh-process recovery are tested independently.
    for expected in ('old_retained', 'candidate_active'):
        result = subprocess.run([sys.executable, '-c', rename_child, str(base)], env=environment,
                                capture_output=True, timeout=120)
        if result.returncode != 23:
            raise RuntimeError('Publication rename crash fixture failed')
        with Publication(base) as publisher:
            view = publisher.inspect()
            assert view['state'] == expected and view['record']['phase'] == 'publishing'
        assert digest(retained) == original_hash
        assert (base / '.account-migration.pending').is_file()
    metadata_child = '''import os,sys
import account_quota_publication as publication
real=os.replace
def abrupt(source,destination,**kwargs):
 real(source,destination,**kwargs)
 if destination==sys.argv[2]:os._exit(23)
publication.os.replace=abrupt
with publication.Publication(sys.argv[1]) as p:p.publish()
'''
    result = subprocess.run([sys.executable, '-c', metadata_child, str(base), metadata.name],
                            env=environment, capture_output=True, timeout=120)
    if result.returncode != 23:
        raise RuntimeError('Publication manifest crash fixture failed')
    with Publication(base) as publisher:
        view = publisher.inspect()
        assert view['state'] == 'manifest_published' and view['record']['phase'] == 'publishing'
        assert publisher.publish() == 'published_fenced'
        assert publisher.publish() == 'published_fenced'
        assert publisher.inspect()['record']['phase'] == 'published'
    assert digest(active) == candidate_hash and digest(retained) == original_hash
    assert not candidate.exists()
    assert json.loads(metadata.read_bytes()) == {**original_manifest, 'generation': new_generation, 'quota_mib': 512}
    assert (meta / ('.quota-old-' + transaction + '.json')).read_bytes() == old_raw
    assert (base / '.account-migration.pending').is_file()
    # Check actual ext4 files under the newly published image and retained old
    # image, never writable activation. Neither journal nor backup is finalized.
    mounted = base / 'verify'
    mounted.mkdir(mode=0o700)
    for image, expected_hash in ((active, candidate_hash), (retained, original_hash)):
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(image), str(mounted))
        verify_projects(mounted, records)
        command('umount', str(mounted))
        assert digest(image) == expected_hash
    assert digest(source) == original_hash and digest(staged) == candidate_hash
    reverse_child = rename_child.replace('p.publish()', 'p.rollback()')
    for expected in ('candidate_retained', 'source_active'):
        result = subprocess.run([sys.executable, '-c', reverse_child, str(base)], env=environment,
                                capture_output=True, timeout=120)
        if result.returncode != 23:
            raise RuntimeError('Rollback image crash fixture failed')
        with Publication(base) as publisher:
            view = publisher.inspect_rollback()
            assert view['state'] == expected and view['record']['phase'] == 'rolling_back'
        assert digest(candidate) == candidate_hash
        assert (base / '.account-migration.pending').is_file()
    reverse_metadata = metadata_child.replace('p.publish()', 'p.rollback()')
    result = subprocess.run([sys.executable, '-c', reverse_metadata, str(base), metadata.name],
                            env=environment, capture_output=True, timeout=120)
    if result.returncode != 23:
        raise RuntimeError('Rollback manifest crash fixture failed')
    with Publication(base) as publisher:
        view = publisher.inspect_rollback()
        assert view['state'] == 'original_manifest_restored' and view['record']['phase'] == 'rolling_back'
        assert publisher.rollback() == 'rolled_back_fenced'
        assert publisher.rollback() == 'rolled_back_fenced'
        assert publisher.inspect_rollback()['record']['phase'] == 'rolled_back'
        try:
            publisher.publish()
        except ValueError:
            pass
        else:
            raise RuntimeError('Rolled-back transaction allowed forward publication')
    assert digest(active) == original_hash and digest(candidate) == candidate_hash
    assert not retained.exists() and metadata.read_bytes() == old_raw
    assert (base / '.account-migration.pending').is_file()
    for image, expected_hash in ((active, original_hash), (candidate, candidate_hash)):
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(image), str(mounted))
        verify_projects(mounted, records)
        command('umount', str(mounted))
        assert digest(image) == expected_hash
    assert digest(source) == original_hash and digest(staged) == candidate_hash
    run_batch_trial(root, intent, candidate_hash, environment)
    print('rollback_image_crash_resume=true rollback_manifest_crash_resume=true rollback_idempotent=true original_manifest_exact=true both_ext4_copies_preserved=true rollback_fence_retained=true')
    print('publication_image_crash_resume=true publication_manifest_crash_resume=true publication_idempotent=true retained_source_manifest=true published_ext4_verified=true publication_fence_retained=true production_ready=false')


def run_batch_trial(root, intent, candidate_hash, environment):
    """Exercise root locking and crash recovery for metadata only."""
    require_lab()
    base = root / 'batch'
    base.mkdir(mode=0o700)
    (base / 'account-meta').mkdir(mode=0o700)
    for lock in (base / '.storage-service.lock', base / 'account-meta/.writer.lock'):
        lock.touch(mode=0o600, exist_ok=False)
    batch = str(uuid.uuid4())
    rows = [dict(intent, owner=str(uuid.uuid4()), transaction=str(uuid.uuid4()),
                 old_generation=str(uuid.uuid4()), new_generation=str(uuid.uuid4())) for _ in range(300)]
    last = rows[-1]
    with BatchJournal(base, batch, last['owner']) as journal:
        journal.begin_batch(rows)
    child = """import os, sys
from account_quota_journal import BatchJournal
with BatchJournal(*sys.argv[1:4]) as journal:
    row = journal.read()
    journal.transition(row['transaction'], 'copying', row['old_generation'], 'verified', candidate_sha256=sys.argv[4])
    os._exit(23)
"""
    result = subprocess.run([sys.executable, '-c', child, str(base), batch, last['owner'], candidate_hash],
                            env=environment, capture_output=True, timeout=30)
    if result.returncode != 23:
        raise RuntimeError('Batch writer interruption failed')
    with BatchJournal(base, batch, last['owner']) as journal:
        expected = rows[:-1] + [dict(last, phase='verified', candidate_sha256=candidate_hash)]
        if journal.read_batch() != expected:
            raise RuntimeError('Batch journal lost owner state')
        try:
            journal.transition(last['transaction'], 'verified', last['old_generation'], 'publishing')
        except ValueError:
            pass
        else:
            raise RuntimeError('Incomplete batch allowed publication')
    print('batch_journal_records=300 batch_exit_reopen=true incomplete_batch_refused=true')
