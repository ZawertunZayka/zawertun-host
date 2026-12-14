"""Real files/locks with root authority mocked; no image operations."""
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


class QuotaJournalTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = pathlib.Path(self.temp.name)
        (self.base / 'account-meta').mkdir(mode=0o700)
        for path in (self.base / '.storage-service.lock', self.base / 'account-meta/.writer.lock'):
            path.write_bytes(b'')
            path.chmod(0o600)
        real_fstat = os.fstat
        def root_info(descriptor):
            value = real_fstat(descriptor)
            return SimpleNamespace(st_mode=value.st_mode, st_uid=0, st_nlink=value.st_nlink, st_size=value.st_size)
        self.root_patch = patch.object(journal.os, 'geteuid', return_value=0)
        self.root_patch.start()
        self.addCleanup(self.root_patch.stop)
        self.fstat_patch = patch.object(journal.os, 'fstat', side_effect=root_info)
        self.fstat_patch.start()
        self.addCleanup(self.fstat_patch.stop)
        self.record = {'format': 'account-quota-copy-v1', 'transaction': str(uuid.uuid4()),
                       'owner': str(uuid.uuid4()), 'old_generation': str(uuid.uuid4()), 'new_generation': str(uuid.uuid4()),
                       'source_mib': 1200, 'target_mib': 512, 'source_sha256': 'a'*64,
                       'source_manifest_sha256': 'c'*64, 'candidate_sha256': None, 'phase': 'copying', 'aborted': False}

    def move(self, store, expected, target, **kwargs):
        return store.transition(self.record['transaction'], expected, self.record['old_generation'], target, **kwargs)

    def test_root_context_and_existing_locks_required(self):
        with self.assertRaises(PermissionError):
            journal.QuotaJournal(self.base).begin(self.record)
        with patch.object(journal.os, 'geteuid', return_value=1000):
            with self.assertRaises(PermissionError):
                with journal.QuotaJournal(self.base):
                    pass
        (self.base / '.storage-service.lock').unlink()
        with self.assertRaises(FileNotFoundError):
            with journal.QuotaJournal(self.base):
                pass
        self.assertFalse((self.base / '.storage-service.lock').exists())

    def test_full_monotonic_lifecycle_retains_fence_and_manifest_hash(self):
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            self.assertEqual(store.read(), self.record)
            self.move(store, 'copying', 'verified', candidate_sha256='b'*64)
            self.move(store, 'verified', 'publishing')
            result = self.move(store, 'publishing', 'published')
            self.assertEqual(result['source_manifest_sha256'], 'c'*64)
            self.assertEqual(result['candidate_sha256'], 'b'*64)
            self.assertTrue((self.base / journal.PENDING).exists())
            with self.assertRaises(ValueError):
                self.move(store, 'published', 'copying')

    def test_unknown_legacy_pending_never_overwritten(self):
        path = self.base / journal.PENDING
        path.write_text('{"format":"single-project-account-v1"}')
        path.chmod(0o600)
        original = path.read_bytes()
        with journal.QuotaJournal(self.base) as store:
            with self.assertRaises(FileExistsError):
                store.begin(self.record)
            with self.assertRaises(ValueError):
                store.read()
        self.assertEqual(path.read_bytes(), original)

    def test_stale_cas_skip_and_publication_abort_refused(self):
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            for transaction, phase, generation in ((str(uuid.uuid4()), 'copying', self.record['old_generation']),
                                                   (self.record['transaction'], 'verified', self.record['old_generation']),
                                                   (self.record['transaction'], 'copying', str(uuid.uuid4()))):
                with self.assertRaises(ValueError):
                    store.transition(transaction, phase, generation, 'verified', candidate_sha256='b'*64)
            with self.assertRaises(ValueError):
                self.move(store, 'copying', 'publishing')
            self.move(store, 'copying', 'verified', candidate_sha256='b'*64)
            self.move(store, 'verified', 'publishing')
            with self.assertRaises(ValueError):
                self.move(store, 'publishing', 'publishing', abort=True)

    def test_abort_retains_fence_and_cannot_resume(self):
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            self.move(store, 'copying', 'copying', abort=True)
            self.assertTrue(store.read()['aborted'])
            with self.assertRaises(ValueError):
                self.move(store, 'copying', 'verified', candidate_sha256='b'*64)
        self.assertTrue((self.base / journal.PENDING).exists())

    def test_strict_fields_duplicate_keys_and_invalid_values(self):
        for field, value in (('format', 'other'), ('owner', '../escape'), ('source_sha256', 'A'*64),
                             ('source_manifest_sha256', ''), ('candidate_sha256', 'b'*64), ('target_mib', 1200), ('source_mib', True),
                             ('new_generation', self.record['old_generation']), ('phase', 'published')):
            data = {**self.record, field: value}
            with self.subTest(field=field), self.assertRaises(ValueError):
                journal.validate(data)
        with journal.QuotaJournal(self.base) as store:
            path = self.base / journal.PENDING
            path.write_text(json.dumps(self.record)[:-1] + ',"phase":"copying"}')
            path.chmod(0o600)
            with self.assertRaises(ValueError):
                store.read()

    def test_private_regular_bounded_pending_and_temporary_fail_closed(self):
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            path = self.base / journal.PENDING
            path.chmod(0o644)
            with self.assertRaises(ValueError):
                store.read()
            path.chmod(0o600)
            temporary = self.base / journal.TEMPORARY
            temporary.write_bytes(b'partial')
            with self.assertRaises(ValueError):
                store.read()
            with self.assertRaises(ValueError):
                self.move(store, 'copying', 'verified', candidate_sha256='b'*64)
            self.assertEqual(temporary.read_bytes(), b'partial')

    def test_existing_locks_serialize_and_cannot_reenter(self):
        with journal.QuotaJournal(self.base) as store:
            with self.assertRaises(BlockingIOError):
                with journal.QuotaJournal(self.base):
                    pass
            with self.assertRaises(ValueError):
                store.__enter__()
            store.begin(self.record)
            self.assertEqual(store.read()['phase'], 'copying')

    def test_pending_symlink_hardlink_oversize_and_interrupted_begin_refused(self):
        path = self.base / journal.PENDING
        outside = self.base / 'other'
        outside.write_text(json.dumps(self.record))
        outside.chmod(0o600)
        with journal.QuotaJournal(self.base) as store:
            path.symlink_to(outside)
            with self.assertRaises(OSError):
                store.read()
            path.unlink()
            os.link(outside, path)
            with self.assertRaises(ValueError):
                store.read()
            path.unlink()
            path.write_bytes(b'x' * (journal.MAX_BYTES + 1))
            path.chmod(0o600)
            with self.assertRaises(ValueError):
                store.read()
            path.unlink()
            with patch.object(journal.os, 'fsync', side_effect=OSError('injected')):
                with self.assertRaises(OSError):
                    store.begin(self.record)
            self.assertTrue(path.exists())
            with self.assertRaises(FileExistsError):
                store.begin(self.record)

    def test_legacy_migrator_rejects_new_format_without_mutation(self):
        import migrate_shared_account as legacy
        from shared_account_storage import PoolRecoveryRequired
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            path = self.base / journal.PENDING
            original = path.read_bytes()
            with patch.object(legacy, 'regular', return_value=SimpleNamespace(st_size=len(original))):
                with self.assertRaises(PoolRecoveryRequired):
                    legacy.read_journal(SimpleNamespace(base=self.base, max_quota=512))
            self.assertEqual(path.read_bytes(), original)

    def test_explicit_rollback_cas_only_after_publication_intent(self):
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            with self.assertRaises(ValueError):
                store.begin_rollback(self.record['transaction'], 'copying', self.record['old_generation'])
            self.move(store, 'copying', 'verified', candidate_sha256='b'*64)
            with self.assertRaises(ValueError):
                store.begin_rollback(self.record['transaction'], 'verified', self.record['old_generation'])
            self.move(store, 'verified', 'publishing')
            for transaction, generation in ((str(uuid.uuid4()), self.record['old_generation']), (self.record['transaction'], str(uuid.uuid4()))):
                with self.assertRaises(ValueError):
                    store.begin_rollback(transaction, 'publishing', generation)
            store.begin_rollback(self.record['transaction'], 'publishing', self.record['old_generation'])
            self.assertEqual(store.read()['phase'], 'rolling_back')
            with self.assertRaises(ValueError):
                self.move(store, 'rolling_back', 'published')
            with self.assertRaises(ValueError):
                store.finish_rollback(str(uuid.uuid4()), self.record['old_generation'])
            store.finish_rollback(self.record['transaction'], self.record['old_generation'])
            self.assertEqual(store.read()['phase'], 'rolled_back')
            with self.assertRaises(ValueError):
                store.finish_rollback(self.record['transaction'], self.record['old_generation'])
        self.assertTrue((self.base / journal.PENDING).exists())

    def test_failed_publication_retains_old_fence_and_new_temporary(self):
        with journal.QuotaJournal(self.base) as store:
            store.begin(self.record)
            with patch.object(journal.os, 'replace', side_effect=OSError('injected')):
                with self.assertRaises(OSError):
                    self.move(store, 'copying', 'verified', candidate_sha256='b'*64)
            self.assertEqual(json.loads((self.base / journal.PENDING).read_text())['phase'], 'copying')
            self.assertEqual(json.loads((self.base / journal.TEMPORARY).read_text())['phase'], 'verified')
            with self.assertRaises(ValueError):
                store.read()




class BatchTest(unittest.TestCase):
    setUp = QuotaJournalTest.setUp

    def batch(self, record):
        return journal.BatchJournal(self.base, self.batch_id, record['owner'])

    def records(self, size):
        self.batch_id = str(uuid.uuid4())
        return [dict(self.record, owner=str(uuid.uuid4()), transaction=str(uuid.uuid4()),
                     old_generation=str(uuid.uuid4()), new_generation=str(uuid.uuid4())) for _ in range(size)]

    def test_batch_300_preserves_all_other_records_and_rejects_legacy_reader(self):
        rows = self.records(300)
        with self.batch(rows[0]) as store:
            store.begin_batch(rows)
        last = rows[-1]
        with self.batch(last) as store:
            store.transition(last['transaction'], 'copying', last['old_generation'], 'verified', candidate_sha256='e'*64)
            self.assertEqual(store.read_batch()[:-1], rows[:-1])
            with self.assertRaises(ValueError):
                store.transition(last['transaction'], 'verified', last['old_generation'], 'publishing')
        with journal.QuotaJournal(self.base) as store, self.assertRaises(ValueError):
            store.read()
        with self.batch(self.record) as store, self.assertRaises(ValueError):
            store.read()
        self.batch_id = str(uuid.uuid4())
        with self.batch(last) as store, self.assertRaises(ValueError):
            store.read()

    def test_conflicts_refused_before_fence(self):
        first, second = self.records(2)
        with self.batch(first) as store:
            for change in (dict(owner=first['owner']), dict(transaction=first['transaction']),
                           dict(target_mib=256), dict(transaction=self.batch_id), dict(aborted=True)):
                with self.assertRaises(ValueError):
                    store.begin_batch([first, dict(second, **change)])
            self.assertFalse((self.base / journal.PENDING).exists())

    def test_interruption_blocks_other_owner_and_reverse_prevents_new_publishes(self):
        rows = self.records(2)
        first, second = rows
        with self.batch(first) as store:
            store.begin_batch(rows)
        for row in rows:
            with self.batch(row) as store:
                store.transition(row['transaction'], 'copying', row['old_generation'], 'verified', candidate_sha256='e'*64)
        with self.batch(first) as store:
            store.transition(first['transaction'], 'verified', first['old_generation'], 'publishing')
        for phase in ('publishing', 'rolling_back', 'rolled_back'):
            with self.batch(second) as store, self.assertRaises(ValueError):
                store.transition(second['transaction'], 'verified', second['old_generation'], 'publishing')
            with self.batch(first) as store:
                self.assertEqual(store.read()['phase'], phase)
                if phase == 'publishing':
                    store.begin_rollback(first['transaction'], phase, first['old_generation'])
                elif phase == 'rolling_back':
                    store.finish_rollback(first['transaction'], first['old_generation'])


if __name__ == '__main__':
    unittest.main()
