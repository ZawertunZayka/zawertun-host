import os
import pathlib
import sys
import tempfile
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import quota_config_snapshot as snapshot


class SnapshotTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = pathlib.Path(temp.name)
        self.tx = str(uuid.uuid4())
        self.directory = self.root / ('quota-' + self.tx)
        self.env = self.root / '.env'
        self.policy = self.root / 'policy'
        raw = b'STORAGE_MODE=account\nUSER_STORAGE_MB=1200\nMAX_PROJECTS=5\n'
        self.env.write_bytes(raw + b'SECRET="private-fixture"\r\n')
        self.policy.write_bytes(raw)
        for path in (self.env, self.policy):
            path.chmod(0o600)
        self.plan = snapshot.plan_quota_config(self.env.read_bytes(), self.policy.read_bytes())
        real = os.fstat

        def root_info(fd):
            info = real(fd)
            return SimpleNamespace(st_uid=0, st_mode=info.st_mode, st_nlink=info.st_nlink,
                                   st_size=info.st_size, st_ctime_ns=info.st_ctime_ns)
        for mock in (patch.object(os, 'geteuid', return_value=0), patch.object(os, 'fstat', side_effect=root_info)):
            mock.start()
            self.addCleanup(mock.stop)

    def capture(self):
        return snapshot.capture(self.root, self.tx, self.env, self.policy,
                                self.plan.old_env_sha256, self.plan.old_policy_sha256)

    def test_roundtrip_is_private_and_never_replaces_source(self):
        digest = self.capture()
        self.assertEqual(self.plan, snapshot.recover(self.root, self.tx, digest))
        self.assertEqual(self.env.read_bytes(), self.plan.old_env)
        self.assertEqual(self.policy.read_bytes(), self.plan.old_policy)
        self.assertTrue(all(path.stat().st_mode & 0o777 == 0o600 for path in self.directory.iterdir()))
        with self.assertRaises(FileExistsError):
            self.capture()
        with self.assertRaises(ValueError):
            snapshot.recover(self.root, self.tx, '0'*64)

    def test_stale_source_or_public_directory_refused_before_creation(self):
        self.root.chmod(0o755)
        with self.assertRaises(ValueError):
            self.capture()
        self.root.chmod(0o700)
        self.env.write_bytes(self.plan.old_env + b'# drift\n')
        with self.assertRaises(ValueError):
            self.capture()
        self.assertFalse(self.directory.exists())

    def test_failed_completion_preserves_originals_and_blocks_reuse(self):
        write = snapshot._write

        def interrupted(fd, name, data):
            if name == 'complete':
                raise OSError('disk full')
            write(fd, name, data)
        with patch.object(snapshot, '_write', side_effect=interrupted), self.assertRaises(OSError):
            self.capture()
        self.assertEqual((self.directory / 'old_env').read_bytes(), self.plan.old_env)
        with self.assertRaises(ValueError):
            snapshot.recover(self.root, self.tx, snapshot._digest(self.tx, self.plan))
        with self.assertRaises(FileExistsError):
            self.capture()

    def test_tampering_links_and_unsafe_permissions_refused(self):
        digest = self.capture()
        path = self.directory / 'new_env'
        path.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            snapshot.recover(self.root, self.tx, digest)
        path.write_bytes(self.plan.new_env)
        path.chmod(0o644)
        with self.assertRaises(ValueError):
            snapshot.recover(self.root, self.tx, digest)
        path.chmod(0o600)
        os.link(path, self.root / 'alias')
        with self.assertRaises(ValueError):
            snapshot.recover(self.root, self.tx, digest)
        path.unlink()
        path.symlink_to(self.root / 'alias')
        with self.assertRaises(OSError):
            snapshot.recover(self.root, self.tx, digest)
