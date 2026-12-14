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


class BrokerVerificationTest(unittest.TestCase):
    def test_running_policy_and_routes_must_match(self):
        from quota_boot import check_broker
        from storage import routing_digest
        policy = dict(USER_STORAGE_MB='512', PLATFORM_STORAGE_MB='163840',
                      MAX_PROJECTS='5', HOST_DISK_RESERVE_MB='5120')
        expected = {'a': dict(quota_mib=512, projects={'p': {}, 'q': {}}),
                    'b': dict(quota_mib=512, projects={})}
        status = dict(ok=True, storage_mode='account', account_quota_mb=512, max_projects=5,
                      active_storage_limit=163840*MIB, active_storage_reserved=1024*MIB,
                      disk_free_reserve=5120*MIB, disk_free=5120*MIB, account_pool_ids=['a', 'b'],
                      routing_sha256=routing_digest({'q': 'a', 'p': 'a'}))
        check_broker(status, policy, expected)
        for key in status:
            with self.subTest(missing=key), self.assertRaises(ValueError):
                check_broker({k: v for k, v in status.items() if k != key}, policy, expected)
        for delta in [dict(maintenance=True), dict(active_storage_limit=122880*MIB),
                      dict(account_quota_mb=1200), dict(max_projects=1), dict(disk_free=5120*MIB-1),
                      dict(account_pool_ids=['a']), dict(active_storage_reserved=512*MIB),
                      dict(routing_sha256=routing_digest({'p': 'b', 'q': 'a'}))]:
            with self.subTest(delta=delta), self.assertRaises(ValueError):
                check_broker({**status, **delta}, policy, expected)

    def test_private_socket_returns_actual_running_policy(self):
        import os
        import tempfile
        import threading
        from unittest.mock import patch
        import quota_preflight
        import storage
        with tempfile.TemporaryDirectory() as tmp:
            base = pathlib.Path(tmp)
            sock = str(base / 'broker.sock')
            with (patch.object(storage, 'BASE', base),
                  patch.object(storage, 'SHARED_ENGINE', None),
                  patch.object(storage, 'SHARED_BINDINGS', {}),
                  patch.dict(os.environ, STORAGE_MODE='account', USER_STORAGE_MB='512', MAX_PROJECTS='5'),
                  patch.object(quota_preflight, 'SOCKET', sock),
                  storage.BoundedStorageServer(sock, storage.StorageHandler) as server):
                worker = threading.Thread(target=server.serve_forever, daemon=True)
                worker.start()
                try:
                    status = quota_preflight.broker('quota-status')
                    self.assertEqual(status['account_pool_ids'], [])
                    self.assertEqual(status['max_projects'], 5)
                    self.assertEqual(status['account_quota_mb'], 512)
                    self.assertEqual(status['active_storage_reserved'], 0)
                    self.assertEqual(status['routing_sha256'], storage.routing_digest({}))
                finally:
                    server.shutdown()
                    worker.join()
