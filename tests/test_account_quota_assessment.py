"""Prerequisite assessment has no copy/resize/publication side effects."""
import contextlib
import pathlib
import sys
import tempfile
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import Mock, patch
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import assess_account_quota as assessment
from shared_account_storage import SharedAccountStorage, PoolRecoveryRequired, MIB
STATIC_GUARD = assessment.require_static_offline
READ_LOCK = assessment.existing_lock


class QuotaAssessmentTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = pathlib.Path(self.temp.name)
        self.owner = str(uuid.uuid4())
        self.engine = SharedAccountStorage(self.base)
        self.data = {'owner': self.owner, 'generation': str(uuid.uuid4()), 'quota_mib': 1200, 'state': 'ready', 'projects': {}}
        self.engine.read = Mock(return_value=self.data)
        self.engine.verify_pool = Mock(return_value=self.base)
        self.usage = SimpleNamespace(f_blocks=300000, f_bfree=290000, f_bavail=280000,
                                     f_frsize=4096, f_files=70000, f_ffree=69900, f_favail=69800)
        for name, value in [('require_offline', None), ('require_static_offline', None), ('directory', self.base),
                            ('existing_lock', contextlib.nullcontext()), ('regular', SimpleNamespace(st_mode=0o600, st_size=1200*MIB))]:
            mock = patch.object(assessment, name, return_value=value)
            setattr(self, name, mock.start())
            self.addCleanup(mock.stop)
        self.statvfs = patch.object(assessment.os, 'statvfs', return_value=self.usage).start()
        self.addCleanup(patch.stopall)
        self.disk = patch.object(assessment.shutil, 'disk_usage', return_value=SimpleNamespace(free=10000*MIB)).start()

    def test_default_target_is_prerequisites_only_and_legacy_quota_unchanged(self):
        result = assessment.assess(self.engine, self.owner)
        self.assertEqual(result['target_mib'], 512)
        self.assertEqual(result['source_mib'], 1200)
        self.assertFalse(result['ready_for_migration'])
        self.assertFalse(result['target_inode_capacity_verified'])
        self.assertEqual(result['used_inodes'], 100)
        self.assertEqual(self.data['quota_mib'], 1200)
        self.assertEqual(list(self.base.iterdir()), [])

    def test_offline_failure_refuses_before_metadata(self):
        for guard in (self.require_offline, self.require_static_offline):
            guard.side_effect = PoolRecoveryRequired('active or unknown')
            with self.assertRaises(PoolRecoveryRequired):
                assessment.assess(self.engine, self.owner)
            self.engine.read.assert_not_called()
            guard.side_effect = None

    def test_pending_migration_or_freeze_refused_without_new_fence(self):
        for relative in ('.account-migration.pending', 'account-meta/.freeze-' + self.owner):
            path = self.base / relative
            path.parent.mkdir(exist_ok=True)
            path.write_text('existing')
            with self.assertRaises(PoolRecoveryRequired):
                assessment.assess(self.engine, self.owner)
            self.assertEqual(path.read_text(), 'existing')
            path.unlink()

    def test_target_bounds_no_fit_and_backup_space_refused(self):
        for target in (0, 63, 1200, 4097, True):
            with self.subTest(target=target), self.assertRaises(ValueError):
                assessment.assess(self.engine, self.owner, target)
        self.usage.f_bfree = 0
        with self.assertRaises(PoolRecoveryRequired):
            assessment.assess(self.engine, self.owner)
        self.usage.f_bfree = 290000
        self.disk.return_value.free = 2*1200*MIB + self.engine.reserve - 1
        with self.assertRaises(PoolRecoveryRequired):
            assessment.assess(self.engine, self.owner)

    def test_existing_readonly_lock_refuses_missing_symlink_or_permissive_file(self):
        import os
        real_fstat = os.fstat
        def root_info(descriptor):
            value = real_fstat(descriptor)
            return SimpleNamespace(st_mode=value.st_mode, st_uid=0, st_nlink=value.st_nlink)
        path = self.base / 'lock'
        with patch.object(assessment.os, 'fstat', side_effect=root_info):
            with self.assertRaises(FileNotFoundError):
                with READ_LOCK(path):
                    self.fail('missing lock accepted')
            self.assertFalse(path.exists())
            path.write_bytes(b'')
            path.chmod(0o644)
            with self.assertRaises(PoolRecoveryRequired):
                with READ_LOCK(path):
                    self.fail('public lock accepted')
            path.chmod(0o600)
            with READ_LOCK(path):
                self.assertEqual(path.read_bytes(), b'')
                with self.assertRaises(BlockingIOError):
                    with READ_LOCK(path):
                        self.fail('competing assessment accepted')
            alias = self.base / 'hardlink'
            os.link(path, alias)
            with self.assertRaises(PoolRecoveryRequired):
                with READ_LOCK(path):
                    self.fail('hardlinked lock accepted')
            alias.unlink()
            link = self.base / 'link'
            link.symlink_to(path)
            with self.assertRaises(OSError):
                with READ_LOCK(link):
                    self.fail('symlink accepted')

    def test_static_active_unknown_and_transitioning_refused(self):
        import subprocess
        for code, state in ((0, 'active'), (3, 'activating'), (1, 'unknown')):
            with patch.object(subprocess, 'run', return_value=SimpleNamespace(returncode=code, stdout=state)):
                with self.assertRaises(PoolRecoveryRequired):
                    STATIC_GUARD()


if __name__ == '__main__':
    unittest.main()
