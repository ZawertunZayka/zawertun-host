import hashlib
import json
import os
import pathlib
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
from account_quota_journal import PENDING
from quota_config_plan import plan_with_verified_budget
from quota_inputs import export
import quota_prepare as prep
from test_quota_config_activation import ActivationFixture


class PrepareTest(ActivationFixture, unittest.TestCase):
    def configure_source(self):
        self.config = plan_with_verified_budget(self.config.old_env, self.config.old_policy, source_mib=122880)

    def setUp(self):
        super().setUp()
        self.marker = self.base / PENDING
        self.marker.rename(self.snapshots / 'previous')
        tx = self.db['owners'][0]['transaction']
        for target in (self.image, self.metadata):
            (target.parent / ('.quota-old-' + tx + target.suffix)).replace(target)
        tool = patch.object(prep.quota_candidate, 'STAGING', self.snapshots)
        tool.start()
        self.addCleanup(tool.stop)
        self.args = self.batch, self.snapshots, self.digest
        self.calls = 0

    def worker(self, kind, digest, *, source_fd):
        self.assertEqual(kind, 'image')
        self.assertEqual(hashlib.sha256(os.read(source_fd, 1201)).hexdigest(), digest)
        self.assertTrue(self.marker.exists())
        self.calls += 1
        path = self.snapshots / 'quota-candidate-abcdefgh'
        path.mkdir(mode=0o700)
        data = b'n'*512
        report = dict(inventory=prep.quota_candidate.INVENTORY, source_sha256=digest, source_mib=1200, target_mib=512, input_kind=kind,
                      image_rollback_verified=True, candidate_sha256=hashlib.sha256(data).hexdigest())
        for name, raw in [('candidate.img', data), ('report.json', json.dumps(report).encode())]:
            (path / name).write_bytes(raw)
            (path / name).chmod(0o600)
        return dict(staging=path.name)

    def test_interrupted_transfer_reuses_candidate_then_exports(self):
        move = prep.publication.rename_noreplace

        def interrupt(*args, **kwargs):
            move(*args, **kwargs)
            if args[1] == 'candidate.img':
                raise InterruptedError()

        with patch.object(prep.quota_candidate, 'stage', side_effect=self.worker):
            with patch.object(prep.publication, 'rename_noreplace', side_effect=interrupt):
                with self.assertRaises(InterruptedError):
                    prep.prepare(*self.args)
            self.assertEqual(json.loads(self.marker.read_bytes())['records'][0]['phase'], 'copying')
            result = prep.prepare(*self.args)
            self.assertEqual(result, prep.prepare(*self.args))
        self.assertEqual(self.calls, 1)
        self.assertEqual(self.image.read_bytes(), b'o'*1200)
        self.assertEqual(self.marker.read_bytes(), (self.snapshots/'journal-verified.json').read_bytes())
        self.assertEqual(result['journal_sha256'], hashlib.sha256(self.marker.read_bytes()).hexdigest())
        absent = self.snapshots / 'absence.json'
        absent.write_bytes(b'{}')
        absent.chmod(0o600)
        self.assertEqual(len(export(*self.args, 'quota_test', 'verified')), 64)

    def test_source_change_after_worker_failure_refused(self):
        with patch.object(prep.quota_candidate, 'stage', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                prep.prepare(*self.args)
        self.image.write_bytes(b'x'*1200)
        with patch.object(prep.quota_candidate, 'stage') as worker, self.assertRaises(ValueError):
            prep.prepare(*self.args)
        worker.assert_not_called()
        self.assertTrue(self.marker.exists())

    def test_foreign_candidate_blocks_intent(self):
        (self.image.parent/'unexpected.img').write_bytes(b'existing')
        with self.assertRaises(ValueError):
            prep.prepare(*self.args)
        self.assertFalse(self.marker.exists())

    def test_refuse_legacy_or_mismatched_verified_receipt(self):
        with patch.object(prep.quota_candidate, 'stage', side_effect=self.worker):
            prep.prepare(*self.args)
            path, = self.snapshots.glob('candidate-*.json')
            saved = json.loads(path.read_bytes())
            legacy = saved.copy()
            del legacy['inventory']
            for record in (legacy, dict(saved, target='a'*64)):
                path.write_bytes(json.dumps(record).encode())
                with self.assertRaisesRegex(ValueError, 'Invalid staging evidence'):
                    prep.prepare(*self.args)
        self.assertEqual(self.calls, 1)
        self.assertEqual(self.image.read_bytes(), b'o'*1200)
