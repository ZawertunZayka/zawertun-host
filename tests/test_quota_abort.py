"""Offline recovery at each interrupted rename, using tiny detached test files."""
import hashlib
import json
import os
import unittest
from unittest.mock import patch

import test_quota_images as images
import account_quota_publication as publication
import quota_abort as abort
from account_quota_journal import PENDING, TEMPORARY
from test_quota_config_activation import ActivationFixture


class SourceRecovery(ActivationFixture, unittest.TestCase):
    configure_source = images.ImageBatchTest.configure_source
    save = images.ImageBatchTest.save
    prepare = images.ImageBatchTest.prepare

    def begin(self, count=3):
        records = self.prepare(count)
        doc = json.loads((self.snapshots / 'inputs.json').read_bytes())
        plan = dict(doc, format='quota-maintenance-v1', plans=[dict(input=x) for x in doc['plans']])
        raw = json.dumps(plan).encode()
        digest = hashlib.sha256(raw).hexdigest()
        self.save('plan.json', raw)
        proof = hashlib.sha256('\n'.join(('quota-source-v1', self.batch, self.config.old_env_sha256, digest)).encode())
        self.save('sql-source.sha256', proof.hexdigest().encode())
        self.abort_args = (*self.args, digest)
        return records

    def cancel(self, action):
        return abort.run(action, *self.abort_args)

    def verify_closed(self, rows):
        self.assertFalse(self.marker.exists())
        self.assertTrue((self.base / ('.quota-closed-' + self.batch + '-abort')).exists())
        vault = self.base / ('.quota-retained-' + self.batch)
        self.assertEqual(len(os.listdir(self.image.parent)), len(rows))
        self.assertEqual(len(os.listdir(self.metadata.parent)), len(rows) + 1)
        for row in rows:
            self.assertEqual((self.image.parent / (row['owner'] + '.img')).read_bytes(), b'o' * 1200)
            original = self.metadata.parent / (row['owner'] + '.json')
            self.assertEqual(hashlib.sha256(original.read_bytes()).hexdigest(), row['source_manifest_sha256'])
            self.assertEqual((vault / ('.quota-' + row['transaction'] + '.img')).read_bytes(), b'n' * 512)

    def test_abort_before_first_rename_retains_candidates(self):
        rows = self.begin()
        self.assertEqual(self.cancel('restore')['restored'], 0)
        with self.assertRaises(ValueError):
            images.run('publish', *self.args)
        self.assertFalse(self.cancel('close')['services_started'])
        self.verify_closed(rows)

    def test_partial_publication_and_interrupted_retention(self):
        rows = self.begin()
        move = publication.rename_noreplace
        def fail_after_move(*args, **kwargs):
            move(*args, **kwargs)
            if args[1] == rows[1]['owner'] + '.img':
                raise InterruptedError()
        with patch.object(publication, 'rename_noreplace', side_effect=fail_after_move), self.assertRaises(InterruptedError):
            images.run('publish', *self.args)
        pending = self.marker.read_bytes()
        self.assertEqual(self.cancel('check')['remaining'], 2)
        self.assertEqual(self.marker.read_bytes(), pending)
        self.assertEqual(self.cancel('restore')['restored'], 2)
        self.assertEqual(self.cancel('restore')['restored'], 0)
        def park(*args, **kwargs):
            move(*args, **kwargs)
            raise InterruptedError()
        with patch.object(abort, 'rename_noreplace', side_effect=park), self.assertRaises(InterruptedError):
            self.cancel('close')
        self.assertEqual(self.cancel('check')['parked'], 1)
        self.assertEqual(self.cancel('close')['retained'], 5)
        self.verify_closed(rows)

    def test_interrupted_manifest_staging_then_journal_recovery(self):
        rows = self.begin(1)
        replace = os.replace
        def stop(src, dst, **kwargs):
            if src.startswith('.quota-new-') or src == TEMPORARY and dst == PENDING and self.marker.exists() and (
                    self.base / ('.quota-abort-' + self.batch)).exists():
                raise InterruptedError()
            return replace(src, dst, **kwargs)
        with patch.object(os, 'replace', side_effect=stop):
            with self.assertRaises(InterruptedError):
                images.run('publish', *self.args)
            for _ in range(2):
                with self.assertRaises(InterruptedError):
                    self.cancel('restore')
                staged = self.base / TEMPORARY
                saved = staged.read_bytes()
                staged.write_bytes(saved[:-1])
                with self.assertRaises(ValueError):
                    self.cancel('recover-journal')
                staged.write_bytes(saved)
                with patch.object(os, 'replace', replace):
                    self.assertTrue(self.cancel('recover-journal')['fenced'])
        self.assertEqual(self.cancel('restore')['restored'], 0)
        self.assertEqual(self.cancel('close')['retained'], 3)
        self.verify_closed(rows)

    def test_refuse_source_or_database_drift_before_moving_any_file(self):
        rows = self.begin()
        images.run('publish', *self.args)
        for path in (self.snapshots / 'sql-source.sha256', self.snapshots / 'plan.json',
                     self.image.parent / (rows[0]['owner'] + '.img'), self.policy):
            before = path.read_bytes()
            path.write_bytes(b'X' * len(before))
            with self.assertRaises(ValueError):
                self.cancel('restore')
            self.assertTrue(self.marker.exists())
            path.write_bytes(before)
        self.save('db-summary.json', b'{}')
        with self.assertRaises(ValueError):
            self.cancel('restore')
        self.assertEqual(self.image.read_bytes(), b'n' * 512)

    def test_cannot_close_while_one_owner_is_still_published(self):
        rows = self.begin()
        images.run('publish', *self.args)
        rollback = publication.Publication.rollback
        def stop(pub):
            rollback(pub)
            raise InterruptedError()
        with patch.object(publication.Publication, 'rollback', stop), self.assertRaises(InterruptedError):
            self.cancel('restore')
        with self.assertRaises(ValueError):
            self.cancel('close')
        self.assertEqual(self.cancel('restore')['restored'], 2)
        self.cancel('close')
        self.verify_closed(rows)
