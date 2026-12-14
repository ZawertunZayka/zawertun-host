import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import quota_resize_trial as trial


class Trial(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_refuse_truncated_or_small_and_clean_up(self):
        with patch.object(trial, 'check') as check, patch.object(trial.shutil, 'disk_usage') as disk:
            disk.return_value.free = 2 ** 34
            for size in (trial.TARGET, 1200 * trial.MIB):
                with self.assertRaises(ValueError):
                    trial.trial_image(io.BytesIO(b'x'), size, self.root)
            check.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [])

    def test_checksum_before_parsing_and_no_link_extraction(self):
        archive = self.root / 'archive'
        with tarfile.open(archive, 'w:gz') as tar:
            info = tarfile.TarInfo('account-images/00000000-0000-0000-0000-000000000001.img')
            info.type = tarfile.SYMTYPE
            info.linkname = 'outside'
            tar.addfile(info)
        with archive.open('rb') as stream, patch.object(os, 'geteuid', return_value=1234):
            with self.assertRaisesRegex(ValueError, 'digest mismatch'):
                trial.rehearse(stream, '0' * 64, self.root)
            with self.assertRaisesRegex(ValueError, 'unexpected account image'):
                trial.rehearse(stream, hashlib.sha256(archive.read_bytes()).hexdigest(), self.root)

    @unittest.skipUnless(all(shutil.which(x) for x in ('mkfs.ext4', 'e2fsck', 'resize2fs', 'debugfs', 'tar')), 'ext4 tools required')
    def test_actual_sparse_ext4_copy_and_original_hash(self):
        if os.geteuid() == 0:
            self.skipTest('rehearsal refuses root')
        source = self.root / 'account-images'
        source.mkdir()
        image = source / '00000000-0000-0000-0000-000000000001.img'
        with image.open('xb') as f:
            f.truncate(1200 * trial.MIB)
        files = self.root / 'files'
        files.mkdir()
        (files / 'index.html').write_bytes(b'ZSTI')
        subprocess.run(['mkfs.ext4', '-q', '-F', '-d', files, image], check=True)
        backup = self.root / 'archive.tar.gz'
        subprocess.run(['tar', '--sparse', '-czf', backup, '-C', self.root, 'account-images'], check=True)
        expected = hashlib.sha256(backup.read_bytes()).hexdigest()
        with backup.open('rb') as stream:
            result = trial.rehearse(stream, expected, self.root)
        self.assertEqual(result['images'], [{'image_rollback_verified': True, 'entries_verified': 2, 'source_mib': 1200, 'trial_mib': 512, 'clean': True, 'lost_found_created': False}])
        self.assertFalse(result['ready_for_migration'])
        self.assertEqual(hashlib.sha256(backup.read_bytes()).hexdigest(), expected)
        self.assertEqual(image.stat().st_size, 1200 * trial.MIB)
        self.assertEqual(list(self.root.glob('quota-trial-*')), [])

    def test_only_exact_lost_found_repair_allowed(self):
        image = self.root / 'copy.img'
        prefix = os.fsencode(image) + b': '
        report = (prefix + b'/lost+found not found.  CREATED.\n' +
                  prefix + b'11/100 files (0.0% non-contiguous), 55/1024 blocks\n')

        def run(command, **kwargs):
            kwargs['stdout'].write(message)
            return subprocess.CompletedProcess(command, status)

        with patch.object(trial.subprocess, 'run', side_effect=run), patch.object(trial, 'check') as check:
            for status, message in [(1, report + b'other repair\n'), (1, b'fixed\n'), (2, report)]:
                with self.assertRaises(ValueError):
                    trial.prepare_copy(image)
            check.assert_not_called()
            status, message = 1, report
            self.assertTrue(trial.prepare_copy(image))
            check.assert_called_once_with('prepared copy check', ['/usr/sbin/e2fsck', '-fn', image])

    def test_inventory_rejects_alias_special_file_and_malformed_listing(self):
        dots = b'/2/040755/0/0/.//\n/2/040755/0/0/..//\n'
        for line in (b'/12/040755/0/0/a//\n/12/040755/0/0/b//',
                     b'/12/120777/0/0/link/4/', b'unknown'):
            with patch.object(trial, 'inspect_inode', return_value=dots + line):
                with self.assertRaises(ValueError):
                    trial.fingerprint(self.root / 'copy.img')

    def test_inventory_distinguishes_hardlinks_and_ownership(self):
        def inventory(second, uid):
            listing = (b'/2/040755/0/0/.//\n/2/040755/0/0/..//\n'
                       b'/12/100644/1/1/a/1/\n/%d/100644/%d/1/b/1/' % (second, uid))
            with (patch.object(trial, 'inspect_inode', side_effect=[listing, b'hash', b'hash']),
                  patch.object(trial, 'inode_times', return_value=dict.fromkeys([2, 12, 13], b'time'))):
                return trial.fingerprint(self.root / 'copy.img')

        entries, links = inventory(12, 1)
        separate, split = inventory(13, 1)
        self.assertEqual(entries, separate)
        self.assertNotEqual(links, split)
        self.assertNotEqual(separate, inventory(13, 2)[0])

    def test_round_trip_refuses_wrong_original_digest(self):
        active, candidate = self.root / 'active.img', self.root / 'copy.img'
        active.write_bytes(b'changed')
        candidate.write_bytes(b'new')
        with patch.object(trial, 'fingerprint', return_value=({}, frozenset())), patch.object(trial, 'check') as check:
            with self.assertRaisesRegex(ValueError, 'rollback image digest mismatch'):
                trial.round_trip(active, candidate, hashlib.sha256(b'old').digest(), ({}, frozenset()))
            check.assert_not_called()
        self.assertEqual(active.read_bytes(), b'changed')
        self.assertEqual(candidate.read_bytes(), b'new')

    def test_round_trip_preserves_occupied_destination(self):
        active, candidate = self.root / 'active.img', self.root / 'copy.img'
        active.write_bytes(b'old')
        candidate.write_bytes(b'new')
        retained = self.root / 'retained.img'
        retained.write_bytes(b'other')
        with self.assertRaisesRegex(ValueError, 'occupied trial destination'):
            trial.round_trip(active, candidate, b'', None)
        self.assertEqual(retained.read_bytes(), b'other')
        self.assertEqual(active.read_bytes(), b'old')

    def test_candidate_destination_and_readback(self):
        import quota_candidate as candidate
        image = self.root / 'small'
        image.write_bytes(b'12345678')
        with patch.object(trial, 'TARGET', 8), patch.object(candidate, 'TARGET', 8), \
                patch.object(trial.os, 'geteuid', return_value=os.getuid() or 1), \
                (self.root / 'output').open('x+b') as output:
            os.fchmod(output.fileno(), 0o644)
            with self.assertRaises(ValueError):
                trial.write_candidate(image, output)
            os.fchmod(output.fileno(), 0o600)
            digest = trial.write_candidate(image, output)
            self.assertEqual(digest, hashlib.sha256(image.read_bytes()).hexdigest())
            with self.assertRaises(ValueError):
                trial.write_candidate(image, output)
        with (self.root / 'output').open('r+b') as output, patch.object(candidate, 'TARGET', 8):
            report = dict(inventory=trial.INVENTORY, target_mib=0, image_rollback_verified=True, source_sha256='1'*64,
                          candidate_sha256=digest, entries_verified=1, source_mib=1200)
            self.assertEqual(candidate.verify(output, report), report)
            output.seek(0)
            output.write(b'X')
            output.flush()
            with self.assertRaisesRegex(ValueError, 'Read-back'):
                candidate.verify(output, report)

    def test_candidate_budget_and_wrong_source_do_not_emit_bytes(self):
        with tempfile.TemporaryFile(dir=self.root) as out, patch.object(trial.shutil, 'disk_usage') as disk:
            size = 1024 * trial.MIB
            disk.return_value.free = 2*size + trial.TARGET + 5120*trial.MIB - 1
            with self.assertRaisesRegex(ValueError, 'insufficient staging space'):
                trial.trial_image(io.BytesIO(), size, self.root, candidate=out)
            disk.return_value.free += 1
            with patch.object(trial, 'MIB', 1), patch.object(trial, 'TARGET', 512):
                with self.assertRaisesRegex(ValueError, 'source image digest mismatch'):
                    trial.trial_image(io.BytesIO(b'x'*1024), 1024, self.root, candidate=out, source_sha256='0'*64)
            self.assertEqual(os.fstat(out.fileno()).st_size, 0)

    @unittest.skipUnless(shutil.which('mkfs.ext4') and shutil.which('debugfs'), 'ext4 tools required')
    def test_metadata_batches_timestamp_and_inline_attribute(self):
        image = self.root / 'metadata.img'
        files = self.root / 'tree'
        files.mkdir()
        for i in range(70):
            (files / str(i)).touch()
        subprocess.run(['mkfs.ext4', '-q', '-F', '-d', files, image, '32M'], check=True)
        before = trial.fingerprint(image)
        subprocess.run(['debugfs', '-w', '-R', 'set_inode_field /69 mtime 12345', image], check=True)
        after = trial.fingerprint(image)
        self.assertNotEqual(before[0][(b'69',)], after[0][(b'69',)])
        subprocess.run(['debugfs', '-w', '-R', 'ea_set /69 user.test value', image], check=True)
        with self.assertRaisesRegex(ValueError, 'extended attributes'):
            trial.fingerprint(image)
