import json
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
from quota_preflight import MIB, preview


class PreflightTest(unittest.TestCase):
    def setUp(self):
        self.policy = b'STORAGE_MODE=account\nMAX_PROJECTS=5\nUSER_STORAGE_MB=1200\n'
        self.env = self.policy + b'PRIVATE_SETTING=synthetic-test-secret\n'
        self.health = dict(ok=True, storage_mode='account', account_quota_mb=1200)
        self.usage = dict(active_storage_limit=122880 * MIB, disk_free_reserve=5120 * MIB)

    def test_preview_only_reports_aggregate_limits(self):
        result = preview(self.env, self.policy, self.health, self.usage)
        self.assertEqual(result, dict(read_only=True, ready_for_migration=False, baseline_required=True,
                                      source_budget_mib=122880, target_budget_mib=163840,
                                      source_pool_mib=1200, target_pool_mib=512, projects_per_account=5))
        self.assertNotIn('secret', json.dumps(result))
        line = b'PLATFORM_STORAGE_MB=122880\n'
        self.assertFalse(preview(self.env+line, self.policy+line, self.health, self.usage)['baseline_required'])

    def test_mismatch_unavailable_or_partial_mib_refused(self):
        for delta in [dict(maintenance=True), dict(ok=False), dict(storage_mode='project'),
                      dict(account_quota_mb=512)]:
            with self.assertRaises(ValueError):
                preview(self.env, self.policy, {**self.health, **delta}, self.usage)
        for delta in [dict(disk_free_reserve=1), dict(active_storage_limit=122880*MIB+1),
                      dict(active_storage_limit=True)]:
            with self.assertRaises(ValueError):
                preview(self.env, self.policy, self.health, {**self.usage, **delta})
