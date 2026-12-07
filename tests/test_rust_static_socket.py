import importlib.util
import os
import pathlib
import socket
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('prepare_static', pathlib.Path(__file__).resolve().parents[1] / 'scripts/prepare-rust-static-socket.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class StaticSocketRecovery(unittest.TestCase):
    def test_stale_socket_is_removed_and_live_socket_is_preserved(self):
        with tempfile.TemporaryDirectory() as name:
            directory = pathlib.Path(name)
            path = directory / 'static.sock'
            listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            listener.bind(str(path))
            listener.listen(1)
            with self.assertRaises(RuntimeError):
                module.prepare(directory, os.geteuid())
            self.assertTrue(path.is_socket())
            listener.close()
            module.prepare(directory, os.geteuid())
            self.assertFalse(path.exists())
            module.prepare(directory, os.geteuid())

    def test_rejects_regular_file_and_insecure_directory(self):
        with tempfile.TemporaryDirectory() as name:
            directory = pathlib.Path(name)
            path = directory / 'static.sock'
            path.write_text('leave intact')
            with self.assertRaises(RuntimeError):
                module.prepare(directory, os.geteuid())
            self.assertEqual(path.read_text(), 'leave intact')
            directory.chmod(0o755)
            with self.assertRaises(RuntimeError):
                module.prepare(directory, os.geteuid())
            self.assertTrue(path.exists())


if __name__ == '__main__':
    unittest.main()
