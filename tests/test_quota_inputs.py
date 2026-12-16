"""Private hand-off between the publication journal and PostgreSQL."""
import hashlib
import json
import pathlib
import sys
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
from account_quota_journal import PENDING
from account_quota_publication import Publication
from quota_config_plan import plan_with_verified_budget
from quota_inputs import export
from test_quota_config_activation import ActivationFixture
from test_quota_cutover_plan import encoded


class ExportTest(ActivationFixture, unittest.TestCase):
    def configure_source(self):
        self.config = plan_with_verified_budget(self.config.old_env, self.config.old_policy, source_mib=122880)

    def setUp(self):
        super().setUp()
        self.output = self.snapshots / 'inputs.json'
        self.absent = self.snapshots / 'absence.json'
        self.absent.write_bytes(b'{}')
        self.absent.chmod(0o600)

    def run_export(self, phase='published'):
        return export(self.batch, self.snapshots, self.digest, 'quota_test', phase)

    def make_verified(self):
        marker = self.base / PENDING
        journal = json.loads(marker.read_bytes())
        row = journal['records'][0]
        tx = row['transaction']
        row['phase'] = 'verified'
        marker.write_bytes(encoded(journal))
        self.image.rename(self.image.parent / ('.quota-' + tx + '.img'))
        (self.image.parent / ('.quota-old-' + tx + '.img')).rename(self.image)
        (self.metadata.parent / ('.quota-old-' + tx + '.json')).replace(self.metadata)

    def test_equal_before_and_after_publication(self):
        self.make_verified()
        with self.assertRaises(ValueError):
            self.run_export()
        first = self.run_export('verified')
        raw = self.output.read_bytes()
        self.assertNotIn(b'synthetic-secret', raw)
        self.assertEqual(hashlib.sha256(raw).hexdigest(), first)
        self.assertEqual(self.output.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(raw)['plans'][0]['sourceManifestRaw'], self.metadata.read_text())
        with Publication(self.base, batch=(self.batch, self.owner)) as pub:
            pub.publish()
        self.assertEqual(self.run_export(), first)
        self.assertEqual(self.output.read_bytes(), raw)

    def test_unchanged_and_absent_owners(self):
        owner = str(uuid.uuid4())
        manifest = dict(self.root['owners'][0]['manifest'], owner=owner, projects={})
        for path, data in ((self.metadata.parent / (owner + '.json'), encoded(manifest)),
                           (self.image.parent / (owner + '.img'), b'x'*512)):
            path.write_bytes(data)
            path.chmod(0o600)
        entry = self.root['owners'][1]
        absence = json.loads(entry['absenceRaw'])
        absence['sourceConfigSha256'] = self.config.old_env_sha256
        self.absent.write_bytes(encoded({entry['owner']: encoded(absence).decode()}))
        with self.assertRaisesRegex(ValueError, 'unchanged pools'):
            self.run_export()
        self.make_verified()
        receipt = self.snapshots / 'unchanged-pools.json'
        with patch('quota_inputs.publication.rename_noreplace', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.run_export('verified')
        self.assertFalse(receipt.exists())
        self.assertFalse(self.output.exists())
        staged = self.snapshots / '.unchanged-pools.next'
        saved = staged.read_bytes()
        first = self.run_export('verified')
        self.assertFalse(staged.exists())
        self.assertEqual(receipt.read_bytes(), saved)
        self.assertEqual(receipt.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(saved)['pools'][owner]['image'], hashlib.sha256(b'x'*512).hexdigest())
        receipt.unlink()
        with self.assertRaisesRegex(ValueError, 'unchanged pools'):
            self.run_export('verified')
        self.assertFalse(receipt.exists())
        receipt.write_bytes(saved)
        receipt.chmod(0o600)
        with Publication(self.base, batch=(self.batch, self.owner)) as pub:
            pub.publish()
        image = self.image.parent / (owner + '.img')
        image.write_bytes(b'z'*512)
        with self.assertRaisesRegex(ValueError, 'unchanged pools'):
            self.run_export()
        image.write_bytes(b'x'*512)
        self.assertEqual(self.run_export(), first)
        result = json.loads(self.output.read_bytes())
        self.assertEqual(result['existing'][0]['owner'], owner)
        self.assertEqual(result['plans'][1]['transaction'], absence['transaction'])
        self.assertNotEqual(result['plans'][0]['rollbackTransaction'], result['plans'][1]['rollbackTransaction'])
        self.absent.write_bytes(encoded({self.owner: encoded(absence).decode()}))
        with self.assertRaises(ValueError):
            self.run_export()

    def test_stale_evidence_or_image_drift_does_not_replace_plan(self):
        self.run_export()
        original = self.output.read_bytes()
        self.output.write_bytes(b'changed')
        with self.assertRaises(ValueError):
            self.run_export()
        self.assertEqual(self.output.read_bytes(), b'changed')
        self.output.write_bytes(original)
        self.image.write_bytes(b'X'*512)
        with self.assertRaises(ValueError):
            self.run_export()
        self.assertEqual(self.output.read_bytes(), original)
        self.assertTrue((self.base / PENDING).exists())

    def test_interruption_before_export_rename(self):
        with patch('quota_inputs.publication.rename_noreplace', side_effect=InterruptedError):
            with self.assertRaises(InterruptedError):
                self.run_export()
        self.assertFalse(self.output.exists())
        staged = self.snapshots / '.inputs.next'
        expected = staged.read_bytes()
        self.assertEqual(self.run_export(), hashlib.sha256(expected).hexdigest())
        self.assertFalse(staged.exists())
        self.assertEqual(self.output.read_bytes(), expected)
        staged.write_bytes(b'partial')
        staged.chmod(0o600)
        with self.assertRaises(ValueError):
            self.run_export()
