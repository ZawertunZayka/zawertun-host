"""Atomically replace only the broker on an isolated filesystem tree."""
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import quota_broker as broker


class BrokerReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        home = Path(temp.name)
        self.live = home / 'app/scripts'
        self.slot = home / 'kit/broker-swap'
        self.source = home / 'kit/scripts'
        for key, path in (('LIVE', self.live), ('SLOT', self.slot), ('SOURCE', self.source)):
            tool = patch.object(broker, key, path)
            tool.start()
            self.addCleanup(tool.stop)
        self.live.mkdir(parents=True)
        self.live.chmod(0o775)
        self.source.mkdir(parents=True)
        for folder in ('google-mail-bridge', '__pycache__'):
            (self.live / folder).mkdir()
        (self.live / '__pycache__/storage.pyc').write_bytes(b'old cache')
        (self.live / '__pycache__/storage.pyc').chmod(0o600)
        (self.live / 'google-mail-bridge/Code.gs').write_bytes(b'mail')
        (self.live / 'backup.sh').write_bytes(b'unchanged')
        (self.live / 'backup.sh').chmod(0o755)
        for name in broker.MODULES:
            if name != 'storage_policy.py':
                (self.live / name).write_bytes(b'version=1')
            (self.source / name).write_bytes(b'version=2')
            (self.source / name).chmod(0o600)
        self.left = os.open(self.live.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.right = os.open(self.slot.parent, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.left)
        self.addCleanup(os.close, self.right)
        self.original = broker.tree(self.live)
        self.candidate = broker.target(self.original, self.source)
        self.args = (self.left, self.right, broker.digest(self.original), broker.digest(self.candidate))

    def test_install_and_revert_keep_original_inode_and_all_other_files(self):
        before = self.live.stat().st_ino
        broker.stage(self.slot, self.candidate)
        with self.assertRaises(FileExistsError):
            broker.stage(self.slot, self.candidate)
        for _ in range(2):
            broker.switch('install', *self.args)
            self.assertEqual(self.slot.stat().st_ino, before)
            self.assertEqual(broker.tree(self.live), self.candidate)
            self.assertFalse((self.live / '__pycache__').exists())
            for key, value in self.original.items():
                if key and key not in broker.MODULES:
                    self.assertEqual(self.candidate[key], value)
        for _ in range(2):
            broker.switch('revert', *self.args)
            self.assertEqual(self.live.stat().st_ino, before)
            self.assertEqual(broker.tree(self.live), self.original)
            self.assertEqual((self.live / '__pycache__/storage.pyc').read_bytes(), b'old cache')

    def test_cache_on_uninstalled_release_is_rejected(self):
        broker.stage(self.slot, self.candidate)
        (self.slot / '__pycache__').mkdir()
        with self.assertRaisesRegex(ValueError, 'bytecode'):
            broker.switch('install', *self.args)
        self.assertEqual(broker.tree(self.live), self.original)

    def test_interruption_after_exchange_never_toggles_the_direction(self):
        broker.stage(self.slot, self.candidate)
        for action in ('install', 'revert'):
            with patch.object(os, 'fsync', side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    broker.switch(action, *self.args)
            after = self.live.stat().st_ino
            broker.switch(action, *self.args)
            self.assertEqual(after, self.live.stat().st_ino)

    def test_rejects_unrelated_edit_even_with_matching_recomputed_digest(self):
        broker.stage(self.slot, self.candidate)
        (self.slot / 'backup.sh').write_bytes(b'changed')
        with self.assertRaises(ValueError):
            broker.switch('install', *self.args)
        with self.assertRaisesRegex(ValueError, 'Unapproved'):
            broker.switch('install', *self.args[:-1], broker.digest(broker.tree(self.slot)))
        self.assertEqual(broker.tree(self.live), self.original)

    def test_refuses_link_special_file_foreign_cache_and_writable_source(self):
        for create in (lambda p: p.symlink_to(self.live / 'storage.py'),
                       lambda p: os.link(self.live / 'storage.py', p),
                       lambda p: os.mkfifo(p)):
            path = self.live / 'unknown'
            create(path)
            with self.assertRaises(ValueError):
                broker.tree(self.live)
            path.unlink()
        (self.live / '__pycache__/unrelated').touch()
        with self.assertRaises(ValueError):
            broker.tree(self.live)
        (self.source / 'storage.py').chmod(0o666)
        with self.assertRaises(ValueError):
            broker.target(self.original, self.source)

    def test_old_configuration_and_closed_journal_required(self):
        config = SimpleNamespace(old_platform_explicit=True, old_env=b'old', old_policy=b'policy')
        with patch.object(broker, '_offline', return_value='masked') as offline, \
             patch.object(broker, 'recover', return_value=config), \
             patch.object(broker._POLICY, 'read_environment') as read:
            read.side_effect = ['old', 'policy', 'changed']
            broker._guard('batch', self.slot, 'sha', self.left)
            with self.assertRaisesRegex(ValueError, 'baseline'):
                broker._guard('batch', self.slot, 'sha', self.left)
            for marker in (broker.PENDING, broker.TEMPORARY):
                path = self.live.parent / marker
                path.touch()
                with self.assertRaisesRegex(ValueError, 'journal'):
                    broker._guard('batch', self.slot, 'sha', self.left)
                path.unlink()
            offline.return_value = 'loaded'
            with self.assertRaisesRegex(ValueError, 'fence'):
                broker._guard('batch', self.slot, 'sha', self.left)
