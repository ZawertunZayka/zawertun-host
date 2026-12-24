import hashlib
import importlib.util
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('prepare', Path(__file__).resolve().parents[1] / 'scripts/prepare-wordpress.py')
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


class OfflineInstaller(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.target = self.root / prepare.FILENAME
        digest = patch.object(prepare, 'DIGEST', hashlib.sha256(b'package').hexdigest())
        digest.start()
        self.addCleanup(digest.stop)

    def test_once_and_reuse(self):
        with patch.object(prepare, 'urlopen', return_value=io.BytesIO(b'package')) as fetch:
            prepare.stage(self.root, download=True)
            prepare.stage(self.root, download=True)
            prepare.stage(self.root)
            fetch.assert_called_once_with(prepare.URL, timeout=180)

    def test_offline_import_and_failed_update_preserve_good_cache(self):
        source = self.root / 'incoming'
        source.write_bytes(b'package')
        with patch.object(prepare, 'urlopen', side_effect=AssertionError):
            prepare.stage(self.root, source)
            source.write_bytes(b'invalid')
            with self.assertRaises(ValueError):
                prepare.stage(self.root, source)
            self.assertEqual(self.target.read_bytes(), b'package')
            self.assertEqual(set(self.root.iterdir()), {source, self.target})

    def test_missing_corrupt_and_symlink_refused(self):
        with patch.object(prepare, 'urlopen', side_effect=AssertionError):
            with self.assertRaises(ValueError):
                prepare.stage(self.root)
            self.target.write_bytes(b'corrupt')
            with self.assertRaises(ValueError):
                prepare.stage(self.root, download=True)
            self.target.unlink()
            self.target.symlink_to(self.root / 'missing')
            with self.assertRaises(ValueError):
                prepare.stage(self.root, download=True)

    def test_explicit_opt_in_only(self):
        env = self.root / '.env'
        self.assertFalse(prepare.enabled(env))
        env.write_text('WORDPRESS_ENABLED=true\n')
        self.assertTrue(prepare.enabled(env))
        env.write_text('WORDPRESS_ENABLED=true\nWORDPRESS_ENABLED=false\n')
        with self.assertRaises(ValueError):
            prepare.enabled(env)


if __name__ == '__main__':
    unittest.main()
