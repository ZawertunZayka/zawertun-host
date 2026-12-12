"""Storage root-policy parsing never evaluates or forwards platform secrets."""
import contextlib
import importlib.util
import io
import pathlib
import stat
import subprocess
import sys
import unittest
from types import SimpleNamespace

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'scripts/configure-storage-policy.py'
sys.path.insert(0, str(SCRIPT.parent))
SPEC = importlib.util.spec_from_file_location('configure_storage_policy', SCRIPT)
policy = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(policy)


class StoragePolicyTest(unittest.TestCase):
    def test_only_allowlisted_nonsecret_values_are_rendered(self):
        settings = policy.parse_policy('''# secret values are deliberately not parsed
MICROSOFT_CLIENT_SECRET="broken quote
SMTP_PASSWORD=$(touch /never-evaluate-this)
export STORAGE_MODE = 'account' # reviewed mode
USER_STORAGE_MB="1200"
MAX_PROJECTS=5
''')
        self.assertEqual(policy.render_policy(settings),
                         b'STORAGE_MODE=account\nUSER_STORAGE_MB=1200\nMAX_PROJECTS=5\nPLATFORM_STORAGE_MB=122880\nHOST_DISK_RESERVE_MB=5120\n')

    def test_missing_values_have_explicit_defaults(self):
        self.assertEqual(policy.parse_policy('SMTP_PASSWORD=ignored\n'),
                         {'STORAGE_MODE': 'project', 'USER_STORAGE_MB': '1200', 'MAX_PROJECTS': '1', 'PLATFORM_STORAGE_MB': '122880', 'HOST_DISK_RESERVE_MB': '5120'})

    def test_duplicate_empty_malformed_or_executable_settings_are_rejected(self):
        samples = ['STORAGE_MODE=account\nSTORAGE_MODE=project', 'USER_STORAGE_MB=',
                   'MAX_PROJECTS', 'MAX_PROJECTS=1 2', 'STORAGE_MODE="account',
                   'USER_STORAGE_MB=$(id)', 'MAX_PROJECTS=`id`', 'MAX_PROJECTS=+5',
                   'MAX_PROJECTS=5.0', 'MAX_PROJECTS=05', 'STORAGE_MODE=unknown',
                   'STORAGE_MODE=account\x00', 'MAX_PROJECTS=' + '9' * 100]
        for text in samples:
            with self.subTest(text=text):
                with self.assertRaises(ValueError):
                    policy.parse_policy(text)

    def test_account_limits_fail_closed_without_breaking_legacy_limits(self):
        for quota, count in [(63, 5), (4097, 5), (1200, 0), (1200, 101)]:
            with self.subTest(quota=quota, count=count):
                with self.assertRaises(ValueError):
                    policy.parse_policy(f'STORAGE_MODE=account\nUSER_STORAGE_MB={quota}\nMAX_PROJECTS={count}\n')
        self.assertEqual(policy.parse_policy('USER_STORAGE_MB=51200\nMAX_PROJECTS=0')['MAX_PROJECTS'], '0')
        for quota, count in [(64, 1), (4096, 100)]:
            self.assertEqual(policy.parse_policy(f'STORAGE_MODE=account\nUSER_STORAGE_MB={quota}\nMAX_PROJECTS={count}')['USER_STORAGE_MB'], str(quota))

    def test_physical_disk_policy_boundaries_and_shared_runtime_validation(self):
        from storage_policy import disk_policy
        for key, value in [('PLATFORM_STORAGE_MB', '63'), ('PLATFORM_STORAGE_MB', '1048577'),
                           ('HOST_DISK_RESERVE_MB', '5119'), ('HOST_DISK_RESERVE_MB', '1048577'),
                           ('PLATFORM_STORAGE_MB', '0122880'), ('HOST_DISK_RESERVE_MB', '+5120'),
                           ('PLATFORM_STORAGE_MB', '$(id)'), ('HOST_DISK_RESERVE_MB', '5.0')]:
            with self.subTest(key=key, value=value):
                with self.assertRaises(ValueError):
                    policy.parse_policy(f'{key}={value}')
                with self.assertRaises(ValueError):
                    disk_policy({key: value})
        settings = policy.parse_policy('PLATFORM_STORAGE_MB=360000\nHOST_DISK_RESERVE_MB=10240')
        self.assertEqual(disk_policy(settings), {'PLATFORM_STORAGE_MB': 360000, 'HOST_DISK_RESERVE_MB': 10240})
        with self.assertRaises(ValueError):
            policy.parse_policy('PLATFORM_STORAGE_MB=64')  # default account quota cannot fit
        with self.assertRaises(ValueError):
            policy.parse_policy('HOST_DISK_RESERVE_MB=5120\nHOST_DISK_RESERVE_MB=6000')

    def test_broker_reads_same_disk_policy_and_rejects_bad_startup(self):
        import os
        env = dict(os.environ, PYTHONPATH=str(SCRIPT.parent), PLATFORM_STORAGE_MB='360000', HOST_DISK_RESERVE_MB='10240')
        result = subprocess.run([sys.executable, '-c', 'import storage; print(storage.ACTIVE_LIMIT, storage.FREE_RESERVE)'],
                                env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), f'{360000 * 1024**2} {10240 * 1024**2}')
        env['HOST_DISK_RESERVE_MB'] = '5119'
        result = subprocess.run([sys.executable, '-c', 'import storage'], env=env,
                                capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Host disk reserve is outside its supported range', result.stderr)

    def test_invalid_values_do_not_appear_in_diagnostics_or_output(self):
        sensitive = 'synthetic-private-value-do-not-echo'
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            try:
                policy.parse_policy('USER_STORAGE_MB=' + sensitive)
            except ValueError as error:
                self.assertNotIn(sensitive, str(error))
            else:
                self.fail('Invalid private value accepted as a quota')
        self.assertEqual(output.getvalue(), '')

    def test_private_regular_validation_rejects_links_wrong_owner_or_permissions(self):
        def info(mode=stat.S_IFREG | 0o600, uid=0, links=1):
            return SimpleNamespace(st_mode=mode, st_uid=uid, st_nlink=links)
        self.assertTrue(policy.private_regular(info()))
        for value in (info(uid=1000), info(links=2), info(mode=stat.S_IFREG | 0o644),
                      info(mode=stat.S_IFLNK | 0o600), info(mode=stat.S_IFIFO | 0o600)):
            self.assertFalse(policy.private_regular(value))

    def test_configuration_size_is_bounded(self):
        with self.assertRaises(ValueError):
            policy.parse_policy('#' * (policy.MAX_ENV_BYTES + 1))


if __name__ == '__main__':
    unittest.main()
