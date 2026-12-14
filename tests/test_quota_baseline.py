import json
import os
import pathlib
import sys
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import quota_baseline as baseline
from account_quota_journal import PENDING
from test_quota_config_activation import ActivationFixture


class BaselineTest(ActivationFixture, unittest.TestCase):
    def configure_source(self):
        pass

    def setUp(self):
        super().setUp()
        self.batch = str(uuid.uuid4())
        self.base.rename(self.snapshots / 'unrelated-fixture')
        self.base.mkdir(mode=0o700)
        for directory in ('account-meta', 'account-images'):
            (self.base / directory).mkdir(mode=0o700)
        for path in (self.base / '.storage-service.lock', self.base / 'account-meta' / '.writer.lock'):
            path.touch(mode=0o600)
        self.args = self.batch, self.snapshots
        self.responses = {
            'health': dict(ok=True, storage_mode='account', account_quota_mb=1200),
            'host-usage': dict(active_storage_limit=122880*1024**2, disk_free_reserve=5120*1024**2),
        }
        tool = patch.object(baseline, 'broker', side_effect=self.responses.__getitem__)
        tool.start()
        self.addCleanup(tool.stop)

    def assert_before_migration(self, env, policy):
        self.assertFalse((self.base / PENDING).exists())
        for path, data in ((self.env, env), (self.policy, policy)):
            self.assertEqual(path.read_bytes(), data)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_prepare_is_private_and_detects_broker_drift(self):
        result = baseline.prepare(*self.args)
        self.assertNotIn('private', json.dumps(result))
        self.assertTrue(result['baseline_required'])
        self.assert_before_migration(self.config.old_env, self.config.old_policy)
        self.responses['host-usage']['active_storage_limit'] = 163840*1024**2
        with self.assertRaises(ValueError):
            baseline.check(*self.args, result['baseline_sha256'])
        with self.assertRaises(FileExistsError):
            baseline.prepare(*self.args)

    def test_partial_pair_can_resume_without_activating_target(self):
        digest = baseline.prepare(*self.args)['baseline_sha256']
        real = os.replace

        def interrupt(*args, **kwargs):
            real(*args, **kwargs)
            raise InterruptedError()

        with patch.object(os, 'replace', side_effect=interrupt), self.assertRaises(InterruptedError):
            baseline.pin(*self.args, digest)
        self.assertEqual(self.policy.read_bytes(), self.config.old_policy)
        result = baseline.pin(*self.args, digest)
        self.assertEqual(baseline.pin(*self.args, digest), result)
        plan = baseline.snapshots.recover(self.snapshots, self.batch, result['snapshot_sha256'])
        self.assert_before_migration(plan.old_env, plan.old_policy)
        self.assertEqual(plan.old_platform_mib, 122880)
        self.assertIn(b'USER_STORAGE_MB=1200', plan.old_env)
        self.assertIn(b'USER_STORAGE_MB=512', plan.new_env)

    def test_refuse_pending_migration_changed_source_and_unverified_backup(self):
        digest = baseline.prepare(*self.args)['baseline_sha256']
        with self.assertRaises(ValueError):
            baseline.pin(*self.args, '0'*64)
        marker = self.base / PENDING
        marker.write_bytes(b'pending')
        with self.assertRaises(ValueError):
            baseline.pin(*self.args, digest)
        marker.unlink()
        self.policy.write_bytes(self.config.old_policy + b'# drift\n')
        with self.assertRaises(ValueError):
            baseline.pin(*self.args, digest)
        self.assertEqual(self.env.read_bytes(), self.config.old_env)
