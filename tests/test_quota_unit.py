"""Use real renameat2 and the systemd file parser, never the active service manager."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import quota_unit as unit


class UnitTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.system = self.root / 'etc/systemd/system'
        self.system.mkdir(parents=True)
        self.file = self.system / unit.UNIT
        self.saved = self.system / unit.SAVED
        self.file.write_bytes(b'[Service]\nExecStart=/bin/true\n')
        self.file.chmod(0o644)
        self.digest = hashlib.sha256(self.file.read_bytes()).hexdigest()
        self.inode = self.file.stat().st_ino
        self.fd = os.open(self.system, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, self.fd)

    def verify_original(self):
        self.assertEqual(unit.inspect(self.fd), ('original', self.digest))
        self.assertEqual(self.file.stat().st_ino, self.inode)
        self.assertFalse(os.path.lexists(self.saved))

    @unittest.skipUnless(shutil.which('systemctl'), 'systemd parser unavailable')
    def test_real_systemd_offline_tree_and_repeat(self):
        def check(state):
            result = subprocess.run(['systemctl', '--root', str(self.root), 'is-enabled', unit.UNIT],
                                    text=True, capture_output=True, timeout=10)
            self.assertEqual(result.stdout.strip(), state, result.stderr)
        check('static')
        for _ in range(2):
            unit.transition(self.fd, 'mask', self.digest)
            self.assertEqual(self.saved.stat().st_ino, self.inode)
            check('masked')
        for _ in range(2):
            unit.transition(self.fd, 'restore', self.digest)
            self.verify_original()
            check('static')

    def test_resume_before_and_after_atomic_exchange(self):
        with patch.object(unit, '_exchange', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                unit.transition(self.fd, 'mask', self.digest)
        self.assertEqual(unit.inspect(self.fd), ('prepared', self.digest))
        unit.transition(self.fd, 'mask', self.digest)
        with patch.object(os, 'unlink', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                unit.transition(self.fd, 'restore', self.digest)
        self.assertEqual(unit.inspect(self.fd), ('prepared', self.digest))
        unit.transition(self.fd, 'restore', self.digest)
        self.verify_original()

    def test_wrong_digest_link_collision_or_writable_file_refused(self):
        with self.assertRaises(ValueError):
            unit.transition(self.fd, 'mask', '0'*64)
        self.verify_original()
        for create in (lambda: self.saved.write_text('other'),
                       lambda: self.saved.symlink_to('/dev/zero'),
                       lambda: os.link(self.file, self.saved)):
            create()
            with self.assertRaises(ValueError):
                unit.transition(self.fd, 'mask', self.digest)
            self.assertTrue(os.path.lexists(self.saved))
            self.saved.unlink()
            self.verify_original()
        self.file.chmod(0o664)
        with self.assertRaises(ValueError):
            unit.transition(self.fd, 'mask', self.digest)

    def test_changed_original_must_remain_masked(self):
        unit.transition(self.fd, 'mask', self.digest)
        self.saved.write_bytes(b'changed\n')
        with self.assertRaises(ValueError):
            unit.transition(self.fd, 'restore', self.digest)
        self.assertEqual(self.file.readlink(), Path('/dev/null'))
        self.assertEqual(self.saved.read_bytes(), b'changed\n')

    def test_manager_must_confirm_persistent_docker_masks_and_stopped_broker(self):
        masked = dict(ActiveState='inactive', Job='', LoadState='masked', UnitFileState='masked', DropInPaths='')
        static = dict(masked, LoadState='loaded', UnitFileState='static')
        with patch.object(unit, '_show') as show:
            show.side_effect = [masked, masked, static]
            self.assertEqual(unit._offline(), 'loaded')
            for index in range(3):
                for change in (dict(ActiveState='active'), dict(Job='12'), dict(UnitFileState='masked-runtime')):
                    states = [masked, masked, static]
                    states[index] = dict(states[index], **change)
                    show.side_effect = states
                    with self.assertRaises(ValueError):
                        unit._offline()

    def test_pending_journal_prevents_restore_and_reload(self):
        unit.transition(self.fd, 'mask', self.digest)
        for marker in (unit.TEMPORARY, unit.PENDING):
            (self.root / marker).touch()
            with patch.object(os, 'geteuid', return_value=0), patch.object(unit, '_offline'), \
                 patch.object(unit._POLICY, 'protected_parent', side_effect=[
                     os.dup(self.fd), os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)]), \
                 patch.object(subprocess, 'run') as command:
                with self.assertRaisesRegex(ValueError, 'pending'):
                    unit.run('restore', self.digest)
                command.assert_not_called()
            self.assertEqual(unit.inspect(self.fd), ('masked', self.digest))
            (self.root / marker).unlink()
