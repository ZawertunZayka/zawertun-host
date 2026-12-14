"""Last-step failures must preserve the maintenance fence and all originals."""
import hashlib
import pathlib
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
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
