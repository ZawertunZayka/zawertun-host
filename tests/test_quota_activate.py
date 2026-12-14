"""SQL evidence must match the pinned storage export before configuration changes."""
import hashlib
import json
import pathlib
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import quota_activate
from quota_config_plan import plan_with_verified_budget
from quota_inputs import export
from test_quota_config_activation import ActivationFixture
from test_quota_cutover_plan import encoded


class ActivateCommandTest(ActivationFixture, unittest.TestCase):
    def configure_source(self):
        self.config = plan_with_verified_budget(self.config.old_env, self.config.old_policy, source_mib=122880)
        self.root['owners'].pop()
        self.db['owners'].pop()
        self.db['userIds'].pop()
        self.db['owners'][0]['sourceConfigSha256'] = self.config.old_env_sha256

    def save(self, name, data):
        path = self.snapshots / name
        raw = encoded(data)
        path.write_bytes(raw)
        path.chmod(0o600)
        return hashlib.sha256(raw).hexdigest()

    def setUp(self):
        super().setUp()
        self.save('absence.json', {})
        export(self.batch, self.snapshots, self.digest, 'quota_test', 'published')
        self.plan = json.loads((self.snapshots / 'inputs.json').read_bytes())
        self.plan['format'] = 'quota-maintenance-v1'
        self.plan['plans'] = [dict(input=self.plan['plans'][0], hash=self.db['owners'][0]['planHash'])]
        self.plan_sha = self.save('plan.json', self.plan)
        self.db_sha = self.save('db-summary.json', self.db)
        self.inventory = self.snapshots / 'root-inventory.json'

    def command(self, direction='apply'):
        return quota_activate.run(direction, self.batch, self.snapshots, self.digest, self.plan_sha, self.db_sha)

    def test_inventory_interruption_retry_and_reversal(self):
        with patch('quota_inputs.publication.rename_noreplace', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.command()
        self.assertFalse(self.inventory.exists())
        self.assert_pair(self.config.old_env, self.config.old_policy)
        self.assertEqual(self.command(), 'activated_fenced')
        raw = self.inventory.read_bytes()
        self.assertEqual(self.command(), 'activated_fenced')
        self.assert_pair(self.config.new_env, self.config.new_policy)
        self.assertEqual(self.command('rollback'), 'restored_fenced')
        self.assertEqual(self.command('rollback'), 'restored_fenced')
        self.assert_pair(self.config.old_env, self.config.old_policy)
        self.assertEqual(self.inventory.read_bytes(), raw)
        self.assertTrue((self.base / '.account-migration.pending').exists())

    def test_rollback_requires_saved_inventory(self):
        self.command()
        self.inventory.unlink()
        with self.assertRaises(FileNotFoundError):
            self.command('rollback')
        with self.assertRaises(FileNotFoundError):
            self.command()
        self.assertFalse(self.inventory.exists())
        self.assert_pair(self.config.new_env, self.config.new_policy)

    def test_wrong_digest_plan_binding_or_summary_never_changes_settings(self):
        for name in ('plan.json', 'db-summary.json'):
            path = self.snapshots / name
            raw = path.read_bytes()
            path.write_bytes(raw + b' ')
            with self.assertRaises(ValueError):
                self.command()
            path.write_bytes(raw)
        self.plan['plans'][0]['hash'] = 'f'*64
        self.plan_sha = self.save('plan.json', self.plan)
        with self.assertRaisesRegex(ValueError, 'transaction'):
            self.command()
        self.plan['plans'][0]['input']['targetGeneration'] = self.batch
        self.plan_sha = self.save('plan.json', self.plan)
        with self.assertRaisesRegex(ValueError, 'storage export'):
            self.command()
        self.assertFalse(self.inventory.exists())
        self.assert_pair(self.config.old_env, self.config.old_policy)
