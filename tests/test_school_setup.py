import pathlib
import runpy
import shutil
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
init_env = runpy.run_path(str(ROOT / 'scripts/init-env.py'))['init_env']
parse_policy = runpy.run_path(str(ROOT / 'scripts/configure-storage-policy.py'))['parse_policy']


class SchoolSetup(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = pathlib.Path(directory.name)
        shutil.copyfile(ROOT / '.env.example', self.root / '.env.example')
        self.env = self.root / '.env'

    def test_account_policy_and_no_overwrite(self):
        init_env(self.root, school=True)
        self.assertEqual(self.env.stat().st_mode & 0o777, 0o600)
        original = self.env.read_text()
        self.assertEqual(parse_policy(original), {
            'MAX_PROJECTS': '5', 'USER_STORAGE_MB': '512', 'STORAGE_MODE': 'account',
            'PLATFORM_STORAGE_MB': '163840', 'HOST_DISK_RESERVE_MB': '5120',
        })
        self.assertIn('\nPROJECT_STORAGE_MB=512\n', original)
        with self.assertRaises(FileExistsError):
            init_env(self.root, school=True)
        self.assertTrue(original == self.env.read_text())

    def test_legacy_template_keeps_project_storage(self):
        init_env(self.root)
        self.assertEqual(parse_policy(self.env.read_text())['STORAGE_MODE'], 'project')

    def test_conflicting_template_never_creates_env(self):
        template = self.root / '.env.example'
        with template.open('a') as stream:
            stream.write('\nMAX_PROJECTS=10\n')
        with self.assertRaises(ValueError):
            init_env(self.root, school=True)
        self.assertFalse(self.env.exists())
