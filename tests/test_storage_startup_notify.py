"""Private sd_notify sockets and simulated slow account restores. No real mounts."""
import contextlib
import os
from pathlib import Path
import socket
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import shared_account_storage as pools
import storage


class StartupNotifyTest(unittest.TestCase):
    def listener(self, abstract=False):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        self.addCleanup(sock.close)
        sock.settimeout(1)
        if abstract:
            name = '@zh-test-' + uuid.uuid4().hex
            sock.bind('\x00' + name[1:])
        else:
            folder = tempfile.TemporaryDirectory()
            self.addCleanup(folder.cleanup)
            name = str(Path(folder.name) / 'notify')
            sock.bind(name)
        env = patch.dict(os.environ, NOTIFY_SOCKET=name)
        env.start()
        self.addCleanup(env.stop)
        return sock

    def assert_quiet(self, sock):
        sock.setblocking(False)
        try:
            with self.assertRaises(BlockingIOError):
                sock.recv(256)
        finally:
            sock.settimeout(1)

    def test_slow_boot_extends_only_on_progress_without_early_readiness(self):
        sock = self.listener()
        progress = storage.restore_notifier(50)
        with patch.object(storage, 'time') as clock:
            for n in range(1, 301):
                clock.monotonic.return_value = 50 + 2*n
                progress(n, 300)
                if n % 15 == 0:
                    self.assertEqual(sock.recv(256), (
                        f'EXTEND_TIMEOUT_USEC=180000000\nSTATUS=Verified {n}/300 account pools'
                    ).encode())
                self.assert_quiet(sock)
        storage.notify_ready()
        self.assertEqual(sock.recv(256), b'READY=1\nSTATUS=Mounted project filesystems and listening')

    def test_deadline_caps_last_extension_and_refuses_more_progress(self):
        sock = self.listener(abstract=True)
        progress = storage.restore_notifier(100)
        with patch.object(storage, 'time') as clock:
            for n in range(1, 9):
                clock.monotonic.return_value = 100 + 100*n
                progress(n, 10)
                expected = min(180, 900 - 100*n)
                self.assertIn(f'EXTEND_TIMEOUT_USEC={expected*1000000}\n'.encode(), sock.recv(256))
            clock.monotonic.return_value = 950
            progress(9, 10)
            self.assertIn(b'EXTEND_TIMEOUT_USEC=50000000\n', sock.recv(256))
            clock.monotonic.return_value = 1000
            with self.assertRaises(TimeoutError):
                progress(10, 10)
        self.assert_quiet(sock)

    def test_unsupervised_restore_needs_no_socket(self):
        with patch.dict(os.environ):
            os.environ.pop('NOTIFY_SOCKET', None)
            self.assertIsNone(storage.restore_notifier(0))
            storage.notify_ready()

    def test_progress_follows_all_ready_bindings_and_skips_failed_pool(self):
        with tempfile.TemporaryDirectory() as home:
            engine = pools.SharedAccountStorage(Path(home).resolve())
            rows = []
            for _ in range(2):
                owner, project = str(uuid.uuid4()), str(uuid.uuid4())
                source = engine.pool(owner) / project
                source.mkdir(mode=0o700, parents=True)
                source.parent.chmod(0o700)
                rows.append(dict(owner=owner, projects={
                    project: dict(state='ready', uid=os.geteuid()),
                }))
            events = []

            def binding(*args):
                events.append('binding')
                if events.count('binding') == 2:
                    raise pools.PoolRecoveryRequired('Unverified second bind')

            with (patch.object(engine, 'locked', return_value=contextlib.nullcontext()),
                  patch.object(engine, '_boot_inventory', return_value=(rows, {})),
                  patch.object(pools, 'mount_image'),
                  patch.object(engine, 'verify_pool', side_effect=lambda _: events.append('pool')),
                  patch.object(engine, 'recover_thaw'),
                  patch.object(pools.os.path, 'ismount', return_value=True),
                  patch.object(engine, 'verify_binding', side_effect=binding)):
                with self.assertRaisesRegex(pools.PoolRecoveryRequired, 'second bind'):
                    engine.restore_accounts(progress=lambda n, total: events.append((n, total)))
            self.assertEqual(events, ['pool', 'binding', (1, 2), 'pool', 'binding'])
