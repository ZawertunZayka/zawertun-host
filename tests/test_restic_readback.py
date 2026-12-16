import hashlib
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tarfile
import unittest
from unittest.mock import patch
import tempfile

import test_migration as fixture

sys.path.insert(0, str(fixture.SCRIPT.parent))
from restic_readback import compare, snapshot_id, check_local_capacity


class Readback(unittest.TestCase):
    def test_local_capacity_preserves_reserve_and_rejects_recursive_paths(self):
        with tempfile.TemporaryDirectory() as parent, patch('restic_readback.shutil.disk_usage') as disk:
            root = Path(parent).resolve() / 'daily'
            repo = root.parent / 'repo'
            root.mkdir()
            repo.mkdir()
            for other in (root, root.parent, root / 'inner'):
                other.mkdir(exist_ok=True)
                with self.assertRaises(ValueError):
                    check_local_capacity(root, str(other), 1)
            check_local_capacity(root, 'sftp:example:/repo', 123)
            disk.assert_not_called()
            for prefix in ('', 'local:'):
                disk.return_value.free = 5 * 1024**3 + 256 * 1024**2
                with self.assertRaises(ValueError):
                    check_local_capacity(root, prefix + str(repo), 1)
                disk.return_value.free += 1
                check_local_capacity(root, prefix + str(repo), 1)
                disk.return_value.free = 8 * 1024**3 + 256 * 1024**2
                with self.assertRaises(ValueError):
                    check_local_capacity(root, prefix + str(repo), 3 * 1024**3)

    def test_require_exact_backup_id(self):
        for identifier in ('a' * 8, 'b' * 64):
            line = json.dumps(dict(message_type='summary', snapshot_id=identifier))
            self.assertEqual(snapshot_id([line]), identifier)
            with self.assertRaises(ValueError):
                snapshot_id([line, line])
        for bad in ([], ['null'], ['{}'], ['{"message_type":"summary","snapshot_id":"latest"}']):
            with self.assertRaises(ValueError):
                snapshot_id(bad)

    def test_stream_requires_exact_regular_file_set(self):
        expected = {'artifact': (3, hashlib.sha256(b'abc').hexdigest())}

        def verify(rows):
            stream = io.BytesIO()
            with tarfile.open(fileobj=stream, mode='w') as archive:
                for name, data in rows:
                    info = tarfile.TarInfo(name)
                    if data is None:
                        info.type = tarfile.SYMTYPE
                        info.linkname = 'elsewhere'
                        archive.addfile(info)
                    else:
                        info.size = len(data)
                        archive.addfile(info, io.BytesIO(data))
            stream.seek(0)
            compare(stream, expected, set())

        good = ('artifact', b'abc')
        verify([good])
        for rows in ([], [good, good], [('../artifact', b'abc')], [good, ('other', b'x')],
                     [('artifact', None)], [('artifact', b'ab')], [('artifact', b'abcx')], [('artifact', b'abx')]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                verify(rows)

    @unittest.skipUnless(shutil.which('restic'), 'restic executable required')
    def test_encrypted_restore_and_rejected_drift(self):
        case = fixture.MigrationSnapshotTest()
        self.addCleanup(case.doCleanups)
        case.setUp()
        root = case.snapshot.resolve()
        dest = root.parent / 'restored'
        env = dict(PATH=os.environ['PATH'], HOME=str(root.parent),
                   RESTIC_PASSWORD=secrets.token_hex(32), RESTIC_REPOSITORY=str(root.parent / 'repo'))
        subprocess.run(['restic', 'init', '--quiet'], check=True, env=env)
        command = [sys.executable, '-B', str(fixture.SCRIPT), 'upload-restic', str(root)]
        result = subprocess.run(command, env=env, capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        identifier = result.stdout.strip().split()[-1]
        self.assertRegex(identifier, r'^[0-9a-f]{8}([0-9a-f]{56})?$')
        subprocess.run(['restic', '--no-cache', 'restore', identifier, '--target', dest, '--quiet'],
                       check=True, env=env)
        fixture.migration.verify(dest / root.relative_to('/'))
        original = (root / '.env').read_bytes()
        (root / '.env').write_bytes(b'x' * len(original))
        failed = subprocess.run(command, env=env, capture_output=True, text=True)
        self.assertNotEqual(failed.returncode, 0)
        self.assertNotIn('verified', failed.stdout)
        self.assertNotIn(env['RESTIC_PASSWORD'], failed.stderr)
        self.assertTrue((root / '.complete').exists())
        self.assertEqual((dest / root.relative_to('/') / '.env').read_bytes(), original)
