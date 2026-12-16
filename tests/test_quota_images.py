"""Crash and all-owner preflight checks with small stand-ins for offline files."""
import hashlib
import json
import os
import pathlib
import sys
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
from account_quota_journal import PENDING, TEMPORARY
import account_quota_publication as publication
from quota_config_plan import plan_with_verified_budget
from quota_images import run
from quota_finalize import close_batch
from quota_inputs import export
from test_quota_config_activation import ActivationFixture
from test_quota_cutover_plan import encoded


class ImageBatchTest(ActivationFixture, unittest.TestCase):
    def configure_source(self):
        self.config = plan_with_verified_budget(self.config.old_env, self.config.old_policy, source_mib=122880)
        self.root['owners'].pop()
        self.db['owners'].pop()
        self.db['userIds'].pop()
        self.db['owners'][0]['sourceConfigSha256'] = self.config.old_env_sha256

    def save(self, name, data):
        path = self.snapshots / name
        path.write_bytes(data)
        path.chmod(0o600)

    def prepare(self, count):
        self.marker = self.base / PENDING
        journal = json.loads(self.marker.read_bytes())
        row = journal['records'][0]
        tx = row['transaction']
        row['phase'] = 'verified'
        self.image.rename(self.image.parent / ('.quota-' + tx + '.img'))
        (self.image.parent / ('.quota-old-' + tx + '.img')).rename(self.image)
        (self.metadata.parent / ('.quota-old-' + tx + '.json')).replace(self.metadata)
        for _ in range(count-1):
            owner, tx, old, new = (str(uuid.uuid4()) for _ in range(4))
            raw = encoded(dict(owner=owner, generation=old, quota_mib=1200, state='ready', projects={}))
            for path, data in ((self.metadata.parent / (owner+'.json'), raw),
                               (self.image.parent / (owner+'.img'), b'o'*1200),
                               (self.image.parent / ('.quota-'+tx+'.img'), b'n'*512)):
                path.write_bytes(data)
                path.chmod(0o600)
            journal['records'].append(dict(row, owner=owner, transaction=tx, old_generation=old,
                                           new_generation=new, source_manifest_sha256=hashlib.sha256(raw).hexdigest()))
        self.marker.write_bytes(json.dumps(journal, sort_keys=True, separators=(',', ':')).encode())
        self.save('absence.json', b'{}')
        inputs = export(self.batch, self.snapshots, self.digest, 'quota_test', 'verified')
        self.args = (self.batch, self.snapshots, self.digest, hashlib.sha256(self.marker.read_bytes()).hexdigest(), inputs)
        return journal['records']

    def test_refuse_late_corruption_before_first_move(self):
        rows = self.prepare(3)
        last = self.image.parent / ('.quota-'+rows[-1]['transaction']+'.img')
        last.write_bytes(b'X'*512)
        with self.assertRaises(ValueError):
            run('publish', *self.args)
        self.assertEqual(self.image.read_bytes(), b'o'*1200)
        self.assertEqual(json.loads(self.marker.read_bytes())['records'], rows)

    def test_check_and_publish_refuse_drift_in_unmodified_512_pool(self):
        owner = str(uuid.uuid4())
        manifest = encoded(dict(owner=owner, generation=str(uuid.uuid4()), quota_mib=512,
                                state='ready', projects={}))
        image = self.image.parent / (owner + '.img')
        for path, data in ((self.metadata.parent / (owner + '.json'), manifest), (image, b'x'*512)):
            path.write_bytes(data)
            path.chmod(0o600)
        rows = self.prepare(1)
        receipt = self.snapshots / 'unchanged-pools.json'
        original = receipt.read_bytes()
        for path, replacement in ((image, b'y'*512), (receipt, original + b' ')):
            previous = path.read_bytes()
            path.write_bytes(replacement)
            for action in ('check-publish', 'publish'):
                with self.assertRaisesRegex(ValueError, 'unchanged pools'):
                    run(action, *self.args)
            self.assertEqual(json.loads(self.marker.read_bytes())['records'], rows)
            self.assertEqual(self.image.read_bytes(), b'o'*1200)
            path.write_bytes(previous)
        self.assertEqual(run('publish', *self.args)['moved'], 1)
        self.assertEqual(image.read_bytes(), b'x'*512)

    def test_resume_interrupted_second_owner_and_skip_completed(self):
        self.prepare(3)
        self.assertEqual(run('check-publish', *self.args)['remaining'], 3)
        with self.assertRaises(ValueError):
            run('publish', *self.args[:3], '0'*64, self.args[-1])
        move = publication.rename_noreplace
        calls = 0

        def interrupt(*args):
            nonlocal calls
            move(*args)
            calls += 1
            if calls == 3:
                raise InterruptedError()

        with patch.object(publication, 'rename_noreplace', side_effect=interrupt), self.assertRaises(InterruptedError):
            run('publish', *self.args)
        phases = [row['phase'] for row in json.loads(self.marker.read_bytes())['records']]
        self.assertEqual(phases, ['published', 'publishing', 'verified'])
        self.assertEqual(run('check-publish', *self.args)['remaining'], 2)
        self.assertEqual(run('publish', *self.args)['moved'], 2)
        self.assertEqual(run('publish', *self.args)['moved'], 0)
        self.assertTrue(self.marker.exists())

    def interrupt_journal(self, action):
        replace = os.replace

        def stop(src, dst, **kwargs):
            if src == TEMPORARY and dst == PENDING:
                raise InterruptedError('journal rename')
            return replace(src, dst, **kwargs)

        with patch.object(os, 'replace', side_effect=stop), self.assertRaisesRegex(InterruptedError, 'journal rename'):
            run(action, *self.args)
        return self.base / TEMPORARY

    def test_recover_exact_staged_journal_at_each_forward_boundary(self):
        self.prepare(2)
        for expected in (['publishing', 'verified'], ['published', 'verified'],
                         ['published', 'publishing'], ['published', 'published']):
            staged = self.interrupt_journal('publish')
            pending = self.marker.read_bytes()
            raw = staged.read_bytes()
            for action in ('publish', 'check-publish', 'recover-journal-rollback'):
                with self.assertRaises(ValueError):
                    run(action, *self.args)
            self.assertEqual(self.marker.read_bytes(), pending)
            self.assertEqual(run('recover-journal-publish', *self.args),
                             dict(journal_recovered=True, moved=0, fenced=True))
            self.assertEqual(self.marker.read_bytes(), raw)
            self.assertEqual([r['phase'] for r in json.loads(raw)['records']], expected)
            self.assertFalse(staged.exists())
        self.assertEqual(run('publish', *self.args)['moved'], 0)

    def test_partial_or_stale_stage_and_image_drift_are_never_committed(self):
        rows = self.prepare(2)
        staged = self.interrupt_journal('publish')
        pending = self.marker.read_bytes()
        raw = staged.read_bytes()
        doc = json.loads(raw)
        doc['records'][0]['phase'] = 'verified'
        doc['records'][1]['phase'] = 'publishing'
        wrong_owner = json.dumps(doc, separators=(',', ':'), sort_keys=True).encode()
        for bad in (raw[:-1], raw + b' ', pending, wrong_owner, raw.replace(b'publishing', b'published')):
            staged.write_bytes(bad)
            with self.assertRaises(ValueError):
                run('recover-journal-publish', *self.args)
            self.assertEqual(self.marker.read_bytes(), pending)
            self.assertEqual(staged.read_bytes(), bad)
        staged.write_bytes(raw)
        last = self.image.parent / ('.quota-' + rows[-1]['transaction'] + '.img')
        last.write_bytes(b'X' * 512)
        with self.assertRaises(ValueError):
            run('recover-journal-publish', *self.args)
        self.assertEqual(self.marker.read_bytes(), pending)
        self.assertEqual(staged.read_bytes(), raw)

    def test_recover_reverse_requires_original_sql_proof_on_every_attempt(self):
        self.prepare(1)
        run('publish', *self.args)
        self.activate()
        self.activate(rollback=True)
        db = encoded(self.db)
        self.save('db-summary.json', db)
        self.save('root-inventory.json', encoded(self.root))
        token = '\n'.join(['quota-verified-v1', self.batch, 'rollback', self.config.old_env_sha256,
                           hashlib.sha256(db).hexdigest()])
        proof = hashlib.sha256(token.encode()).hexdigest().encode()
        self.save('sql-rollback.sha256', proof)
        for phase in ('rolling_back', 'rolled_back'):
            staged = self.interrupt_journal('rollback')
            pending = self.marker.read_bytes()
            self.save('sql-rollback.sha256', b'0' * 64)
            with self.assertRaises(ValueError):
                run('recover-journal-rollback', *self.args)
            self.assertEqual(self.marker.read_bytes(), pending)
            self.assertTrue(staged.exists())
            self.save('sql-rollback.sha256', proof)
            self.assertTrue(run('recover-journal-rollback', *self.args)['fenced'])
            self.assertEqual(json.loads(self.marker.read_bytes())['records'][0]['phase'], phase)
        self.assertEqual(run('rollback', *self.args)['moved'], 0)
        self.assertEqual(self.image.read_bytes(), b'o' * 1200)

    def test_reverse_requires_matching_sql_and_receipts(self):
        self.prepare(1)
        run('publish', *self.args)
        with self.assertRaises(ValueError):
            run('rollback', *self.args)
        self.activate()
        self.activate(rollback=True)
        db = encoded(self.db)
        self.save('db-summary.json', db)
        self.save('root-inventory.json', encoded(self.root))
        self.save('sql-rollback.sha256', b'0'*64)
        with self.assertRaises(ValueError):
            run('rollback', *self.args)
        token = '\n'.join(['quota-verified-v1', self.batch, 'rollback', self.config.old_env_sha256,
                           hashlib.sha256(db).hexdigest()])
        self.save('sql-rollback.sha256', hashlib.sha256(token.encode()).hexdigest().encode())
        self.assertEqual(run('check-rollback', *self.args)['remaining'], 1)
        self.assertEqual(run('rollback', *self.args)['moved'], 1)
        self.assertEqual(run('rollback', *self.args)['moved'], 0)
        self.assertEqual(self.image.read_bytes(), b'o'*1200)
        self.assertTrue(self.marker.exists())

    def test_interrupted_config_reverses_images_and_closes_without_fake_apply(self):
        self.prepare(1)
        run('publish', *self.args)
        replace = os.replace

        def interrupt(src, dst, **kwargs):
            replace(src, dst, **kwargs)
            if dst == self.env.name:
                raise InterruptedError()

        with patch.object(os, 'replace', side_effect=interrupt), self.assertRaises(InterruptedError):
            self.activate()
        self.assert_pair(self.config.new_env, self.config.old_policy)
        self.activate(rollback=True)
        self.assert_pair(self.config.old_env, self.config.old_policy)
        prefix = '.quota-config-' + self.batch
        interrupted = self.base / (prefix + '.interrupted')
        self.assertFalse((self.base / (prefix + '.applied')).exists())
        root, db = encoded(self.root), encoded(self.db)
        self.save('db-summary.json', db)
        self.save('root-inventory.json', root)
        token = '\n'.join(['quota-verified-v1', self.batch, 'rollback', self.config.old_env_sha256,
                           hashlib.sha256(db).hexdigest()])
        proof = hashlib.sha256(token.encode()).hexdigest()
        self.save('sql-rollback.sha256', proof.encode())
        original = interrupted.read_bytes()
        interrupted.write_bytes(b'0'*64)
        with self.assertRaises(ValueError):
            run('rollback', *self.args)
        self.assertEqual(self.image.read_bytes(), b'n'*512)
        interrupted.write_bytes(original)
        self.assertEqual(run('rollback', *self.args)['moved'], 1)
        self.assertEqual(self.image.read_bytes(), b'o'*1200)
        args = (self.base, self.batch, self.snapshots, self.digest, root, db)
        kwargs = dict(direction='rollback', sql_check=proof,
                      journal_sha256=hashlib.sha256(self.marker.read_bytes()).hexdigest())
        self.assertEqual(close_batch(*args, **kwargs), 'checked_fenced')
        self.assertTrue(self.marker.exists())
        archive = close_batch(*args, **kwargs, dry_run=False)
        self.assertTrue((self.base / archive).is_file())
        self.assertFalse(self.marker.exists())
        self.assertFalse((self.base / (prefix + '.applied')).exists())
