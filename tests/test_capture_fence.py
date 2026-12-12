"""Capture must recheck the migration fence after acquiring the writer lock."""
import contextlib
import importlib.util
import pathlib
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'scripts/migration-verify.py'
SPEC = importlib.util.spec_from_file_location('capture_fence_verify', SCRIPT)
capture = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(capture)


class CaptureFenceTest(unittest.TestCase):
    def test_migration_published_while_capture_waits_refuses_before_freeze_or_archive(self):
        for symlink in (False, True):
            with self.subTest(symlink=symlink), tempfile.TemporaryDirectory() as temporary:
                installation = pathlib.Path(temporary)
                data = installation / 'data'
                data.mkdir()
                snapshot = installation / 'snapshot'
                snapshot.mkdir()
                pending = data / '.account-migration.pending'

                @contextlib.contextmanager
                def locked():
                    # The fast precheck has passed; simulate the preceding writer
                    # durably publishing its migration fence before releasing lock.
                    if symlink:
                        pending.symlink_to(data / 'absent')
                    else:
                        pending.write_text('migration in progress')
                    yield

                engine = SimpleNamespace(locked=locked, mark_freeze=Mock())
                fake_module = SimpleNamespace(SharedAccountStorage=Mock(return_value=engine))
                with patch.dict(sys.modules, {'shared_account_storage': fake_module}), \
                     patch.object(capture, 'snapshot_storage_mode', return_value='account'), \
                     patch('subprocess.Popen') as archive:
                    with self.assertRaisesRegex(ValueError, 'Finish storage migration'):
                        capture.capture_account_storage(snapshot, installation)
                    engine.mark_freeze.assert_not_called()
                    archive.assert_not_called()
                self.assertEqual(list(snapshot.iterdir()), [])
                self.assertTrue(pending.exists() or pending.is_symlink())


if __name__ == '__main__':
    unittest.main()
