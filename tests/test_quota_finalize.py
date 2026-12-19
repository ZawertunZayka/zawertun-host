"""Last-step failures must preserve the maintenance fence and all originals."""
import hashlib
import pathlib
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import quota_close
import account_quota_publication as publication
from account_quota_journal import PENDING
from quota_config_plan import plan_with_verified_budget
from quota_finalize import finalize
from quota_retention import relocate
from test_quota_config_activation import ActivationFixture
from test_quota_cutover_plan import encoded


class FinalizationTest(ActivationFixture, unittest.TestCase):
    def configure_source(self):
        self.config = plan_with_verified_budget(self.config.old_env, self.config.old_policy, source_mib=122880)
        self.root['owners'].pop()
        self.db['owners'].pop()
        self.db['userIds'].pop()
        self.db['owners'][0]['sourceConfigSha256'] = self.config.old_env_sha256

    def setUp(self):
        super().setUp()
        self.args = (self.base, self.batch, self.snapshots, self.digest, encoded(self.root), encoded(self.db))
        self.marker = self.base / PENDING
        self.activate()

    def check(self, direction):
        parts = ['quota-verified-v1', self.batch, direction, self.config.old_env_sha256,
                 hashlib.sha256(self.args[-1]).hexdigest()]
        return hashlib.sha256('\n'.join(parts).encode()).hexdigest()

    def finish(self, direction='apply', proof=None):
        return finalize(*self.args, direction=direction, sql_check=proof or self.check(direction))

    def test_incomplete_retention_wrong_direction_and_wrong_sql_stay_fenced(self):
        with self.assertRaises(ValueError):
            self.finish()
        relocate(*self.args)
        for proof in ('0' * 64, self.check('rollback')):
            with self.assertRaises(ValueError):
                self.finish(proof=proof)
        with self.assertRaises(ValueError):
            self.finish(direction='rollback')
        self.assertTrue(self.marker.is_file())

    def test_occupied_mount_and_existing_completion_are_preserved(self):
        relocate(*self.args)
        directory = self.base / 'projects' / 'unclaimed'
        directory.mkdir(parents=True)
        file = directory / 'existing'
        file.write_bytes(b'keep')
        with self.assertRaises(ValueError):
            self.finish()
        self.assertEqual(file.read_bytes(), b'keep')
        file.unlink()
        archive = self.base / ('.quota-closed-' + self.batch + '-apply')
        archive.write_bytes(b'existing')
        with self.assertRaises(FileExistsError):
            self.finish()
        self.assertEqual(archive.read_bytes(), b'existing')
        self.assertTrue(self.marker.is_file())

    def test_conflicting_archived_direction_blocks_release(self):
        relocate(*self.args)
        archive = self.base / ('.quota-closed-' + self.batch + '-rollback')
        archive.symlink_to('absent')
        with self.assertRaisesRegex(ValueError, 'Opposite direction'):
            self.finish()
        self.assertTrue(self.marker.is_file())
        self.assertTrue(archive.is_symlink())

    def test_atomic_release_preserves_journal_and_evidence(self):
        relocate(*self.args)
        original = self.marker.read_bytes()
        with patch.object(publication, 'rename_noreplace', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.finish()
        self.assertEqual(self.marker.read_bytes(), original)
        archive = self.base / self.finish()
        self.assertFalse(self.marker.exists())
        self.assertEqual(archive.read_bytes(), original)
        self.assertEqual(self.image.read_bytes(), b'n' * 512)
        with self.assertRaises(FileNotFoundError):
            self.finish()

    def test_verified_rollback_archives_original_journal(self):
        self.activate(rollback=True)
        with publication.Publication(self.base, batch=(self.batch, self.owner)) as publisher:
            publisher.rollback()
        relocate(*self.args, rolled_back=True)
        original = self.marker.read_bytes()
        archive = self.base / self.finish('rollback')
        self.assertEqual(archive.read_bytes(), original)
        self.assertFalse(self.marker.exists())
        self.assertEqual(self.image.read_bytes(), b'o' * 1200)

    def prepare_close(self, direction='apply'):
        data = {
            'journal-' + direction + '.json': self.marker.read_bytes(),
            'root-inventory.json': self.args[-2],
            'db-summary.json': self.args[-1],
            'sql-' + direction + '.sha256': self.check(direction).encode() + b'\n',
        }
        for name, raw in data.items():
            path = self.snapshots / name
            path.write_bytes(raw)
            path.chmod(0o600)
        tool = patch.object(quota_close, 'BASE', self.base)
        tool.start()
        self.addCleanup(tool.stop)
        return self.batch, direction, self.snapshots, self.digest

    def test_capture_is_fenced_restartable_and_refuses_conflicts(self):
        args = self.prepare_close()
        dest = self.snapshots / 'journal-apply.json'
        staged = self.snapshots / '.journal-apply.json.next'
        dest.rename(staged)
        self.assertEqual(quota_close.run('capture', *args), 'captured_fenced')
        self.assertFalse(staged.exists())
        self.assertEqual(dest.read_bytes(), self.marker.read_bytes())
        self.assertEqual(quota_close.run('capture', *args), 'captured_fenced')
        dest.write_bytes(b'conflicting')
        with self.assertRaises(ValueError):
            quota_close.run('capture', *args)
        self.assertEqual(dest.read_bytes(), b'conflicting')
        self.assertTrue(self.marker.is_file())

    def test_capture_checks_sql_before_creating_evidence(self):
        args = self.prepare_close()
        dest = self.snapshots / 'journal-apply.json'
        dest.unlink()
        (self.snapshots / 'sql-apply.sha256').write_bytes(b'0'*64)
        with self.assertRaises(ValueError):
            quota_close.run('capture', *args)
        self.assertFalse(dest.exists())
        self.assertTrue(self.marker.is_file())

    def test_check_is_nonmutating_and_lost_commit_can_be_replayed(self):
        args = self.prepare_close()
        vault = self.base / ('.quota-retained-' + self.batch)
        self.assertEqual(quota_close.run('status', *args), 'pending')
        self.assertEqual(quota_close.run('check', *args), 'checked_fenced')
        self.assertFalse(vault.exists())
        move = publication.rename_noreplace

        def interrupted(*values, **kwargs):
            move(*values, **kwargs)
            raise InterruptedError()

        for expected in ('pending', 'pending', 'archived'):
            with patch.object(publication, 'rename_noreplace', side_effect=interrupted):
                with self.assertRaises(InterruptedError):
                    quota_close.run('commit', *args)
            self.assertEqual(quota_close.run('status', *args), expected)
        with patch.object(quota_close, 'close_batch') as close:
            self.assertEqual(quota_close.run('commit', *args), 'archived')
            close.assert_not_called()
        self.assertEqual(len(list(vault.iterdir())), 2)

    def test_close_rejects_bad_evidence_without_moving_first_file(self):
        args = self.prepare_close()
        for name in ('sql-apply.sha256', 'db-summary.json', 'journal-apply.json', 'root-inventory.json'):
            path = self.snapshots / name
            old = path.read_bytes()
            path.write_bytes(old + b' ')
            with self.subTest(name=name), self.assertRaises(ValueError):
                quota_close.run('commit', *args)
            path.write_bytes(old)
        self.assertFalse((self.base / ('.quota-retained-' + self.batch)).exists())
        self.assertTrue(self.marker.exists())

    def test_cancellation_marker_and_archive_exclude_normal_closure(self):
        args = self.prepare_close()
        for name in ('.quota-abort-' + self.batch, '.quota-closed-' + self.batch + '-abort'):
            conflict = self.base / name
            conflict.touch(mode=0o600)
            with self.assertRaises(ValueError):
                quota_close.run('commit', *args)
            conflict.unlink()
        self.assertEqual(quota_close.run('commit', *args), 'archived')
        conflict.touch(mode=0o600)
        with self.assertRaises(ValueError):
            quota_close.run('status', *args)

    def test_rollback_close_and_conflicting_journal(self):
        self.activate(rollback=True)
        with publication.Publication(self.base, batch=(self.batch, self.owner)) as publisher:
            publisher.rollback()
        args = self.prepare_close('rollback')
        self.assertEqual(quota_close.run('commit', *args), 'archived')
        self.marker.write_bytes((self.snapshots / 'journal-rollback.json').read_bytes())
        with self.assertRaises(ValueError):
            quota_close.run('status', *args)
        self.assertTrue(self.marker.is_file())

    def test_boot_requires_closed_batch_and_matching_mounts(self):
        import json
        import shared_account_storage as storage
        args = self.prepare_close()
        with self.assertRaises(ValueError):
            quota_close.run('verify-boot', *args)
        quota_close.run('commit', *args)
        for name in ('accounts', 'projects'):
            (self.base / name).mkdir()
        with (patch('quota_boot.directory'),
              patch.object(storage, 'regular', side_effect=lambda path: path.stat()),
              patch.object(storage, 'MIB', 1),
              patch.object(storage.SharedAccountStorage, 'verify_pool', return_value=self.base / 'accounts' / self.owner),
              patch.object(storage.SharedAccountStorage, 'verify_binding') as binding):
            self.assertEqual(quota_close.run('verify-boot', *args), 'mounts_verified')
            self.assertTrue(binding.called)
            binding.side_effect = storage.PoolRecoveryRequired('wrong mount')
            with self.assertRaises(storage.PoolRecoveryRequired):
                quota_close.run('verify-boot', *args)
            data = json.loads(self.metadata.read_bytes())
            data['generation'] = self.batch
            self.metadata.write_bytes(encoded(data))
            with self.assertRaisesRegex(ValueError, 'inventory drift'):
                quota_close.run('verify-boot', *args)
