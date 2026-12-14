"""Publication state/CAS/crash tests with tiny files, no Docker or real images."""
import contextlib
import hashlib
import json
import os
import pathlib
import sys
import tempfile
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import account_quota_journal as journal
import account_quota_publication as publication


class QuotaPublicationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = pathlib.Path(self.temp.name)
        self.images, self.meta = self.base / 'account-images', self.base / 'account-meta'
        self.images.mkdir(mode=0o700)
        self.meta.mkdir(mode=0o700)
        real_fstat = os.fstat
        def root_info(descriptor):
            value = real_fstat(descriptor)
            fields = ('st_mode', 'st_nlink', 'st_size', 'st_dev', 'st_ino', 'st_mtime_ns', 'st_ctime_ns')
            return SimpleNamespace(**{key: getattr(value, key) for key in fields}, st_uid=0)
        for tool in (patch.object(journal.os, 'geteuid', return_value=0),
                     patch.object(journal.os, 'fstat', side_effect=root_info),
                     patch.object(publication, 'require_offline'), patch.object(publication, 'require_static_offline'),
                     patch.object(publication, 'existing_lock', side_effect=lambda path: contextlib.nullcontext()),
                     patch.object(publication.subprocess, 'run', return_value=SimpleNamespace(stdout=b'')),
                     patch.object(publication, 'MIB', 1)):
            tool.start()
            self.addCleanup(tool.stop)
        self.owner, self.transaction, self.old_generation, self.new_generation = (str(uuid.uuid4()) for _ in range(4))
        self.source = self.images / (self.owner + '.img')
        self.candidate = self.images / ('.quota-' + self.transaction + '.img')
        self.old = self.images / ('.quota-old-' + self.transaction + '.img')
        self.metadata = self.meta / (self.owner + '.json')
        self.old_metadata = self.meta / ('.quota-old-' + self.transaction + '.json')
        self.original = {'owner': self.owner, 'generation': self.old_generation, 'quota_mib': 128, 'state': 'ready',
                         'projects': {str(uuid.uuid4()): {'uid': 23001, 'state': 'ready'}, str(uuid.uuid4()): {'uid': 23002, 'state': 'ready'}}}
        self.old_raw = json.dumps(self.original, indent=2).encode()
        for path, data in ((self.source, b'o'*128), (self.candidate, b'n'*64), (self.metadata, self.old_raw),
                           (self.base / '.storage-service.lock', b''), (self.meta / '.writer.lock', b'')):
            path.write_bytes(data)
            path.chmod(0o600)
        self.record = {'format': 'account-quota-copy-v1', 'transaction': self.transaction, 'owner': self.owner,
                       'old_generation': self.old_generation, 'new_generation': self.new_generation,
                       'source_mib': 128, 'target_mib': 64, 'source_sha256': hashlib.sha256(self.source.read_bytes()).hexdigest(),
                       'source_manifest_sha256': hashlib.sha256(self.old_raw).hexdigest(),
                       'candidate_sha256': None, 'phase': 'copying', 'aborted': False}
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            store.transition(self.transaction, 'copying', self.old_generation, 'verified', candidate_sha256=hashlib.sha256(self.candidate.read_bytes()).hexdigest())

    def assert_published(self):
        self.assertEqual(self.source.read_bytes(), b'n'*64)
        self.assertEqual(self.old.read_bytes(), b'o'*128)
        self.assertEqual(self.old_metadata.read_bytes(), self.old_raw)
        current = json.loads(self.metadata.read_bytes())
        self.assertEqual(current, {**self.original, 'quota_mib': 64, 'generation': self.new_generation})
        self.assertTrue((self.base / journal.PENDING).exists())

    def test_publish_retains_source_manifest_and_fence_idempotently(self):
        with publication.Publication(self.base) as publisher:
            self.assertEqual(publisher.inspect()['state'], 'prepared')
            self.assertEqual(publisher.publish(), 'published_fenced')
            self.assertEqual(publisher.inspect()['state'], 'manifest_published')
            self.assertEqual(publisher.publish(), 'published_fenced')
        self.assert_published()

    def test_resume_after_each_image_rename(self):
        real_rename = publication.rename_noreplace
        for desired, state in ((self.old.name, 'old_retained'), (self.source.name, 'candidate_active')):
            def crash(parent, source, destination):
                real_rename(parent, source, destination)
                if destination == desired:
                    raise RuntimeError('simulated process loss')
            with publication.Publication(self.base) as publisher:
                with patch.object(publication, 'rename_noreplace', side_effect=crash):
                    with self.assertRaises(RuntimeError):
                        publisher.publish()
                self.assertEqual(publisher.inspect()['state'], state)
        with publication.Publication(self.base) as publisher:
            publisher.publish()
        self.assert_published()

    def test_resume_after_manifest_replace(self):
        real_replace = os.replace
        def crash(source, destination, **kwargs):
            real_replace(source, destination, **kwargs)
            if destination == self.metadata.name:
                raise RuntimeError('simulated process loss')
        with publication.Publication(self.base) as publisher:
            with patch.object(publication.os, 'replace', side_effect=crash):
                with self.assertRaises(RuntimeError):
                    publisher.publish()
            self.assertEqual(publisher.inspect()['state'], 'manifest_published')
            # Resume must fsync the metadata directory before declaring the
            # published journal durable; the interrupted rename did not do so.
            real_fsync, real_transition = os.fsync, publisher.journal.transition
            synchronized = set()
            def sync(descriptor):
                real_fsync(descriptor)
                synchronized.add(descriptor)
            def transition(*args, **kwargs):
                self.assertIn(publisher.meta, synchronized)
                self.assertIn(publisher.images, synchronized)
                return real_transition(*args, **kwargs)
            with patch.object(publication.os, 'fsync', side_effect=sync), \
                 patch.object(publisher.journal, 'transition', side_effect=transition):
                publisher.publish()
        self.assert_published()

    def test_unrelated_retained_destination_never_overwritten(self):
        self.old.write_bytes(b'foreign')
        self.old.chmod(0o600)
        with publication.Publication(self.base) as publisher:
            with self.assertRaises(ValueError):
                publisher.publish()
        self.assertEqual(self.old.read_bytes(), b'foreign')
        self.assertEqual(self.source.read_bytes(), b'o'*128)
        self.assertEqual(self.metadata.read_bytes(), self.old_raw)

    def test_wrong_candidate_hash_manifest_binding_or_capacity_refused(self):
        for path, altered in ((self.candidate, b'x'*64), (self.candidate, b'n'*63),
                              (self.metadata, self.old_raw.replace(b'23001', b'23003'))):
            original = path.read_bytes()
            path.write_bytes(altered)
            with publication.Publication(self.base) as publisher:
                with self.assertRaises(ValueError):
                    publisher.publish()
            self.assertEqual(self.source.read_bytes(), b'o'*128)
            path.write_bytes(original)

    def test_attached_images_and_freeze_refused(self):
        with publication.Publication(self.base) as publisher:
            for call in range(3):
                values = [SimpleNamespace(stdout=b'') for _ in range(3)]
                values[call] = SimpleNamespace(stdout=b'/dev/loop9: attached')
                with patch.object(publication.subprocess, 'run', side_effect=values):
                    with self.assertRaises(ValueError):
                        publisher.publish()
            (self.meta / ('.freeze-' + self.owner)).write_bytes(b'pending')
            with self.assertRaises(ValueError):
                publisher.publish()

    def test_backup_or_offline_guard_failure_precedes_changes(self):
        for name in ('require_offline', 'require_static_offline', 'existing_lock'):
            with patch.object(publication, name, side_effect=RuntimeError('guard failed')):
                with self.assertRaises(RuntimeError):
                    with publication.Publication(self.base):
                        pass
            self.assertEqual(self.source.read_bytes(), b'o'*128)
            self.assertFalse(self.old.exists())

    def assert_rolled_back(self):
        self.assertEqual(self.source.read_bytes(), b'o'*128)
        self.assertEqual(self.candidate.read_bytes(), b'n'*64)
        self.assertFalse(self.old.exists())
        self.assertEqual(self.metadata.read_bytes(), self.old_raw)
        self.assertTrue((self.base / journal.PENDING).exists())

    def test_explicit_rollback_idempotent_and_forward_restart_forbidden(self):
        with publication.Publication(self.base) as publisher:
            publisher.publish()
            self.assertEqual(publisher.rollback(), 'rolled_back_fenced')
            self.assertEqual(publisher.inspect_rollback()['state'], 'original_manifest_restored')
            self.assertEqual(publisher.rollback(), 'rolled_back_fenced')
            with self.assertRaises(ValueError):
                publisher.publish()
        self.assert_rolled_back()

    def test_inverse_crashes_after_both_image_moves(self):
        real_rename = publication.rename_noreplace
        with publication.Publication(self.base) as publisher:
            publisher.publish()
            for desired, state in ((self.candidate.name, 'candidate_retained'), (self.source.name, 'source_active')):
                def crash(parent, source, destination):
                    real_rename(parent, source, destination)
                    if destination == desired:
                        raise RuntimeError('simulated inverse process loss')
                with patch.object(publication, 'rename_noreplace', side_effect=crash):
                    with self.assertRaises(RuntimeError):
                        publisher.rollback()
                self.assertEqual(publisher.inspect_rollback()['state'], state)
            publisher.rollback()
        self.assert_rolled_back()

    def test_inverse_crash_after_manifest_replace_and_barrier_refusal(self):
        real_replace = os.replace
        with publication.Publication(self.base) as publisher:
            publisher.publish()
            def crash(source, destination, **kwargs):
                real_replace(source, destination, **kwargs)
                if destination == self.metadata.name:
                    raise RuntimeError('simulated inverse metadata process loss')
            with patch.object(publication.os, 'replace', side_effect=crash):
                with self.assertRaises(RuntimeError):
                    publisher.rollback()
            self.assertEqual(publisher.inspect_rollback()['state'], 'original_manifest_restored')
            with patch.object(publisher, '_sync_inventory', side_effect=OSError('barrier failed')):
                with self.assertRaises(OSError):
                    publisher.rollback()
            self.assertEqual(publisher.journal.read()['phase'], 'rolling_back')
            publisher.rollback()
        self.assert_rolled_back()

    def test_inverse_directory_fsync_failure_reseals_before_completion(self):
        real_fsync = os.fsync
        with publication.Publication(self.base) as publisher:
            publisher.publish()
            def fail_after_reverse_move(descriptor):
                if descriptor == publisher.images and not self.source.exists() and self.candidate.exists():
                    raise OSError('injected inverse directory barrier')
                real_fsync(descriptor)
            with patch.object(publication.os, 'fsync', side_effect=fail_after_reverse_move):
                with self.assertRaises(OSError):
                    publisher.rollback()
            self.assertEqual(publisher.inspect_rollback()['state'], 'candidate_retained')
            self.assertEqual(publisher.journal.read()['phase'], 'rolling_back')
            publisher.rollback()
        self.assert_rolled_back()

    def test_verified_cannot_rollback_and_unrelated_candidate_not_overwritten(self):
        with publication.Publication(self.base) as publisher:
            with self.assertRaises(ValueError):
                publisher.rollback()
            publisher.publish()
            self.candidate.write_bytes(b'foreign')
            self.candidate.chmod(0o600)
            with self.assertRaises(ValueError):
                publisher.rollback()
            self.assertEqual(self.candidate.read_bytes(), b'foreign')
            self.assertEqual(publisher.journal.read()['phase'], 'published')

    def test_rollback_of_publishing_before_any_image_mutation(self):
        with publication.Publication(self.base) as publisher:
            publisher.journal.transition(self.transaction, 'verified', self.old_generation, 'publishing')
            self.assertEqual(publisher.rollback(), 'rolled_back_fenced')
        self.assert_rolled_back()

    def test_rollback_after_forward_old_retention_before_candidate_active(self):
        real_rename = publication.rename_noreplace
        def crash(parent, source, destination):
            real_rename(parent, source, destination)
            if destination == self.old.name:
                raise RuntimeError('injected forward stop')
        with publication.Publication(self.base) as publisher:
            with patch.object(publication, 'rename_noreplace', side_effect=crash):
                with self.assertRaises(RuntimeError):
                    publisher.publish()
            publisher.rollback()
        self.assert_rolled_back()

    def test_noreplace_helper_refuses_existing_destination(self):
        descriptor = os.open(self.images, os.O_RDONLY | os.O_DIRECTORY)
        try:
            with self.assertRaises(FileExistsError):
                publication.rename_noreplace(descriptor, self.candidate.name, self.source.name)
        finally:
            os.close(descriptor)
        self.assertEqual(self.source.read_bytes(), b'o'*128)
        self.assertEqual(self.candidate.read_bytes(), b'n'*64)

    def test_two_owner_batch_publication_crash_resume_and_reverse_rollback_under_one_fence(self):
        # Replace only this test's initialized single-owner fixture journal.
        (self.base / journal.PENDING).unlink()
        batch_id, second_owner, second_tx, second_old_gen, second_new_gen = (str(uuid.uuid4()) for _ in range(5))
        second_source = self.images / (second_owner + '.img')
        second_candidate = self.images / ('.quota-' + second_tx + '.img')
        second_retained = self.images / ('.quota-old-' + second_tx + '.img')
        second_meta = self.meta / (second_owner + '.json')
        second_old_meta = self.meta / ('.quota-old-' + second_tx + '.json')
        second_manifest = {'owner': second_owner, 'generation': second_old_gen, 'quota_mib': 128, 'state': 'ready',
                           'projects': {str(uuid.uuid4()): {'uid': 24001, 'state': 'ready'}}}
        second_raw = json.dumps(second_manifest, indent=2).encode()
        for path, data in ((second_source, b'p'*128), (second_candidate, b'q'*64), (second_meta, second_raw)):
            path.write_bytes(data)
            path.chmod(0o600)
        second_record = {**self.record, 'transaction': second_tx, 'owner': second_owner,
                         'old_generation': second_old_gen, 'new_generation': second_new_gen,
                         'source_sha256': hashlib.sha256(second_source.read_bytes()).hexdigest(),
                         'source_manifest_sha256': hashlib.sha256(second_raw).hexdigest()}
        fence = self.base / journal.PENDING
        with journal.BatchJournal(self.base, batch_id, self.owner) as store:
            store.begin_batch([self.record, second_record])
            store.transition(self.transaction, 'copying', self.old_generation, 'verified',
                             candidate_sha256=hashlib.sha256(self.candidate.read_bytes()).hexdigest())
        with publication.Publication(self.base, batch=(batch_id, self.owner)) as publisher:
            with self.assertRaises(ValueError):
                publisher.publish()  # A still-copying sibling blocks publication.
        self.assertEqual(self.source.read_bytes(), b'o'*128)
        self.assertFalse(self.old.exists())
        self.assertTrue(fence.exists())
        with journal.BatchJournal(self.base, batch_id, self.owner) as store:
            self.assertEqual(store.read()['phase'], 'verified')
        with journal.BatchJournal(self.base, batch_id, second_owner) as store:
            store.transition(second_tx, 'copying', second_old_gen, 'verified',
                             candidate_sha256=hashlib.sha256(second_candidate.read_bytes()).hexdigest())
        with publication.Publication(self.base, batch=(batch_id, self.owner)) as publisher:
            self.assertEqual(publisher.publish(), 'published_fenced')
        self.assert_published()
        real_rename = publication.rename_noreplace
        def crash_second(parent, source, destination):
            real_rename(parent, source, destination)
            if destination == second_retained.name:
                raise RuntimeError('simulated second-owner process loss')
        with publication.Publication(self.base, batch=(batch_id, second_owner)) as publisher:
            with patch.object(publication, 'rename_noreplace', side_effect=crash_second):
                with self.assertRaises(RuntimeError):
                    publisher.publish()
            self.assertEqual(publisher.inspect()['state'], 'old_retained')
        self.assertTrue(fence.exists())
        with journal.BatchJournal(self.base, batch_id, self.owner) as store:
            self.assertEqual(store.read()['phase'], 'published')
        with journal.BatchJournal(self.base, batch_id, second_owner) as store:
            self.assertEqual(store.read()['phase'], 'publishing')
        with publication.Publication(self.base, batch=(batch_id, second_owner)) as publisher:
            self.assertEqual(publisher.publish(), 'published_fenced')
            self.assertEqual(publisher.publish(), 'published_fenced')
        self.assertEqual(second_source.read_bytes(), b'q'*64)
        self.assertEqual(second_retained.read_bytes(), b'p'*128)
        self.assertEqual(second_old_meta.read_bytes(), second_raw)
        self.assertEqual(json.loads(second_meta.read_bytes()), {**second_manifest, 'generation': second_new_gen, 'quota_mib': 64})
        self.assert_published()
        # Roll back in reverse publication order while retaining the same fence.
        with publication.Publication(self.base, batch=(batch_id, second_owner)) as publisher:
            self.assertEqual(publisher.rollback(), 'rolled_back_fenced')
            self.assertEqual(publisher.rollback(), 'rolled_back_fenced')
        self.assertEqual(second_source.read_bytes(), b'p'*128)
        self.assertEqual(second_candidate.read_bytes(), b'q'*64)
        self.assertFalse(second_retained.exists())
        self.assertEqual(second_meta.read_bytes(), second_raw)
        self.assert_published()  # A sibling rollback must not touch the first owner.
        with publication.Publication(self.base, batch=(batch_id, self.owner)) as publisher:
            self.assertEqual(publisher.rollback(), 'rolled_back_fenced')
        self.assert_rolled_back()
        for owner in (self.owner, second_owner):
            with journal.BatchJournal(self.base, batch_id, owner) as store:
                self.assertEqual(store.read()['phase'], 'rolled_back')
        self.assertTrue(fence.exists())

    def test_published_inconsistent_inventory_is_not_reapplied(self):
        with publication.Publication(self.base) as publisher:
            publisher.publish()
            self.metadata.write_bytes(self.old_raw)
            with self.assertRaises(ValueError):
                publisher.publish()
        self.assertEqual(self.source.read_bytes(), b'n'*64)


if __name__ == '__main__':
    unittest.main()
