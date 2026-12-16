"""Offline config pair transitions on private files with mocked host authority."""
import contextlib
import hashlib
import os
import pathlib
import sys
import tempfile
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import account_quota_journal as journal
import account_quota_publication as publication
import quota_config_activation as activation
import quota_config_snapshot as snapshot
import quota_retention as retention
import test_quota_cutover_plan as inventory


class ActivationFixture:
    def setUp(self):
        inventory.QuotaCutoverTest.setUp(self)
        self.configure_source()
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        home = pathlib.Path(temporary.name)
        self.base, self.snapshots = home / 'data', home / 'private'
        images, meta = self.base / 'account-images', self.base / 'account-meta'
        self.env = home / '.env'
        self.policy = home / 'etc' / 'zawertun-storage-policy.env'
        for directory in (self.base, images, meta, self.snapshots, self.policy.parent):
            directory.mkdir(mode=0o700)
        real_fstat = os.fstat

        def root_info(fd):
            info = real_fstat(fd)
            fields = ('st_mode', 'st_nlink', 'st_size', 'st_dev', 'st_ino', 'st_mtime_ns', 'st_ctime_ns')
            return SimpleNamespace(**{key: getattr(info, key) for key in fields}, st_uid=0, st_gid=0)

        for tool in (patch.object(activation, 'ENV_PATH', self.env),
                     patch.object(activation, 'POLICY_PATH', self.policy),
                     patch.object(os, 'geteuid', return_value=0),
                     patch.object(os, 'fstat', side_effect=root_info),
                     patch.object(publication, 'require_offline'), patch.object(publication, 'require_static_offline'),
                     patch.object(publication, 'existing_lock', side_effect=lambda path: contextlib.nullcontext()),
                     patch.object(publication.subprocess, 'run', return_value=SimpleNamespace(stdout=b'')),
                     patch.object(publication, 'MIB', 1)):
            tool.start()
            self.addCleanup(tool.stop)

        self.batch = str(uuid.uuid4())
        target = self.root['owners'][0]['manifest']
        self.owner = target['owner']
        self.image = images / (self.owner + '.img')
        self.metadata = meta / (self.owner + '.json')
        source = dict(target, generation=str(uuid.uuid4()), quota_mib=1200)
        tx = self.db['owners'][0]['transaction']
        for path, data in ((self.env, self.config.old_env), (self.policy, self.config.old_policy),
                           (self.base / '.storage-service.lock', b''), (meta / '.writer.lock', b''),
                           (self.image, b'n'*512), (self.metadata, inventory.encoded(target)),
                           (images / ('.quota-old-' + tx + '.img'), b'o'*1200),
                           (meta / ('.quota-old-' + tx + '.json'), inventory.encoded(source))):
            path.write_bytes(data)
            path.chmod(0o600)
        self.digest = snapshot.capture(self.snapshots, self.batch, self.env, self.policy,
                                       self.config.old_env_sha256, self.config.old_policy_sha256)
        old = source['generation']
        record = {'format': 'account-quota-copy-v1', 'transaction': tx, 'owner': self.owner,
                  'old_generation': old, 'new_generation': target['generation'],
                  'source_mib': 1200, 'target_mib': 512, 'source_sha256': hashlib.sha256(b'o'*1200).hexdigest(),
                  'source_manifest_sha256': hashlib.sha256(inventory.encoded(source)).hexdigest(),
                  'candidate_sha256': None, 'phase': 'copying', 'aborted': False}
        with journal.BatchJournal(self.base, self.batch, self.owner) as store:
            store.begin_batch([record])
            store.transition(tx, 'copying', old, 'verified', candidate_sha256=hashlib.sha256(b'n'*512).hexdigest())
            store.transition(tx, 'verified', old, 'publishing')
            store.transition(tx, 'publishing', old, 'published')

    def record_existing_export(self):
        # This fixture starts after publication. Save the verified export's
        # exact unchanged pool bytes, including those outside the copy journal.
        hashes = {}
        for row in self.db['owners']:
            if row['kind'] == 'unchanged_allocated':
                owner = row['owner']
                image = (self.image.parent / (owner + '.img')).read_bytes()
                manifest = (self.metadata.parent / (owner + '.json')).read_bytes()
                hashes[owner] = dict(image=hashlib.sha256(image).hexdigest(),
                                     manifest=hashlib.sha256(manifest).hexdigest())
        receipt = self.snapshots / activation.UNCHANGED
        receipt.write_bytes(activation.unchanged_receipt(self.batch, self.digest, hashes))
        receipt.chmod(0o600)
        return receipt

    def activate(self, rollback=False):
        return activation.activate(self.base, self.batch, self.snapshots, self.digest,
                                   inventory.encoded(self.root), inventory.encoded(self.db), rollback=rollback)

    def assert_pair(self, env, policy):
        self.assertEqual(self.env.read_bytes(), env)
        self.assertEqual(self.policy.read_bytes(), policy)
        for path in (self.env, self.policy):
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertTrue((self.base / journal.PENDING).is_file())
        self.assertEqual(snapshot.recover(self.snapshots, self.batch, self.digest), self.config)

    def configure_source(self):
        pass


class ActivationTest(ActivationFixture, unittest.TestCase):
    def test_apply_and_reverse_are_idempotent_and_retain_fence(self):
        for _ in range(2):
            self.assertEqual(self.activate(), 'activated_fenced')
            self.assert_pair(self.config.new_env, self.config.new_policy)
        for _ in range(2):
            self.assertEqual(self.activate(rollback=True), 'restored_fenced')
            self.assert_pair(self.config.old_env, self.config.old_policy)

    def interrupt(self, path, rollback=False):
        replace = os.replace

        def crash(src, dst, **kwargs):
            replace(src, dst, **kwargs)
            if pathlib.Path(dst).name == path.name:
                raise RuntimeError('exit before directory sync')

        with patch.object(os, 'replace', side_effect=crash), self.assertRaisesRegex(RuntimeError, 'exit before'):
            self.activate(rollback)
        self.assert_pair(self.config.new_env, self.config.old_policy)

    def test_resume_after_interruption_in_both_directions(self):
        self.interrupt(self.env)
        self.assertEqual(self.activate(), 'activated_fenced')
        self.assert_pair(self.config.new_env, self.config.new_policy)
        self.interrupt(self.policy, rollback=True)
        self.assertEqual(self.activate(rollback=True), 'restored_fenced')
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def test_image_rollback_requires_complete_config_restoration(self):
        def reverse_image():
            with journal.BatchJournal(self.base, self.batch, self.owner) as store:
                row = store.read()
                return store.begin_rollback(row['transaction'], 'published', row['old_generation'])

        self.interrupt(self.env)
        with self.assertRaises(ValueError):
            reverse_image()
        self.activate()
        with self.assertRaises(ValueError):
            reverse_image()
        self.interrupt(self.policy, rollback=True)
        with self.assertRaises(ValueError):
            reverse_image()
        self.activate(rollback=True)
        self.assert_pair(self.config.old_env, self.config.old_policy)
        self.assertEqual(reverse_image()['phase'], 'rolling_back')

    def test_interrupted_apply_can_be_reversed_without_finishing_forward(self):
        self.interrupt(self.env)
        self.assertEqual(self.activate(rollback=True), 'restored_fenced')
        self.assert_pair(self.config.old_env, self.config.old_policy)
        with self.assertRaises(ValueError):
            self.activate()

    def test_evidence_change_during_interruption_is_refused(self):
        self.interrupt(self.env)
        self.db['owners'][0]['planHash'] = 'e'*64
        with self.assertRaises(ValueError):
            self.activate()
        self.assert_pair(self.config.new_env, self.config.old_policy)

    def test_recovery_checks_exact_bytes_of_unchanged_pools(self):
        owner, generation = str(uuid.uuid4()), str(uuid.uuid4())
        manifest = {'owner': owner, 'generation': generation, 'quota_mib': 512,
                    'state': 'ready', 'projects': {}}
        self.root['owners'].append({'owner': owner, 'manifest': manifest})
        self.db['userIds'].append(owner)
        self.db['owners'].append(dict(self.db['owners'][0], owner=owner, kind='unchanged_allocated',
                                       targetGeneration=generation, projects=[], sourceQuotaMb=512,
                                       transaction=None, planHash=None))
        image = self.image.parent / (owner + '.img')
        metadata = self.metadata.parent / (owner + '.json')
        image.write_bytes(b'a' * 512)
        metadata.write_bytes(inventory.encoded(manifest))
        for path in (image, metadata):
            path.chmod(0o600)
        with self.assertRaisesRegex(ValueError, 'unchanged pools'):
            self.activate()
        receipt = self.record_existing_export()
        original = image.read_bytes()
        image.write_bytes(b'b' * 512)
        with self.assertRaisesRegex(ValueError, 'unchanged pools'):
            self.activate()
        self.assertFalse((self.base / ('.quota-config-' + self.batch + '.begin')).exists())
        self.assert_pair(self.config.old_env, self.config.old_policy)
        image.write_bytes(original)
        self.interrupt(self.env)
        saved = receipt.read_bytes()
        receipt.unlink()
        for reverse in (False, True):
            with self.assertRaisesRegex(ValueError, 'unchanged pools'):
                self.activate(reverse)
        receipt.write_bytes(saved)
        receipt.chmod(0o600)
        for path, replacement in ((image, b'b' * 512), (metadata, metadata.read_bytes() + b'\n')):
            original = path.read_bytes()
            path.write_bytes(replacement)
            for rollback in (False, True):
                with self.subTest(path=path.suffix, rollback=rollback):
                    with self.assertRaisesRegex(ValueError, 'Stale activation evidence'):
                        self.activate(rollback)
                    self.assert_pair(self.config.new_env, self.config.old_policy)
                    self.assertEqual(path.read_bytes(), replacement)
            path.write_bytes(original)
        self.assertEqual(self.activate(), 'activated_fenced')
        self.assertEqual(self.activate(rollback=True), 'restored_fenced')
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def test_config_drift_does_not_overwrite_either_file(self):
        foreign = self.config.old_policy + b'# operator change\n'
        self.policy.write_bytes(foreign)
        with self.assertRaises(ValueError):
            self.activate()
        self.assert_pair(self.config.old_env, foreign)

    def test_stale_batch_transaction_is_refused_before_changes(self):
        self.db['owners'][0]['transaction'] = str(uuid.uuid4())
        with self.assertRaises(ValueError):
            self.activate()
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def test_undeclared_pool_or_manifest_blocks_activation(self):
        for parent, suffix in ((self.image.parent, '.img'), (self.metadata.parent, '.json')):
            extra = parent / (str(uuid.uuid4()) + suffix)
            extra.write_bytes(b'undeclared')
            extra.chmod(0o600)
            with self.assertRaises(ValueError):
                self.activate()
            self.assert_pair(self.config.old_env, self.config.old_policy)
            extra.unlink()

    def test_hidden_entries_block_activation_and_recovery_until_resolved(self):
        images, meta = self.image.parent, self.metadata.parent
        other = str(uuid.uuid4())
        for path in (images / f'.quota-old-{other}.img', images / f'.quota-{other}.img',
                     meta / f'.quota-old-{other}.json', meta / '.pool-incomplete',
                     meta / f'.freeze-{other}'):
            with self.subTest(path=path.name):
                path.write_bytes(b'unknown')
                with self.assertRaisesRegex(ValueError, 'Unexpected active inventory'):
                    self.activate()
                self.assert_pair(self.config.old_env, self.config.old_policy)
                path.unlink()

        self.interrupt(self.env)
        stray = meta / '.hidden-link'
        stray.symlink_to(self.base / 'missing')
        for rollback in (False, True):
            with self.assertRaisesRegex(ValueError, 'Unexpected active inventory'):
                self.activate(rollback)
            self.assert_pair(self.config.new_env, self.config.old_policy)
        self.assertTrue(stray.is_symlink())
        stray.unlink()
        self.assertEqual(self.activate(), 'activated_fenced')
        self.assertEqual(self.activate(rollback=True), 'restored_fenced')
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def test_rollback_refuses_operator_changes(self):
        self.activate()
        foreign = self.config.new_env + b'# operator change\n'
        self.env.write_bytes(foreign)
        with self.assertRaises(ValueError):
            self.activate(rollback=True)
        self.assert_pair(foreign, self.config.new_policy)

    def test_tampered_image_or_manifest_is_refused(self):
        for path in (self.image, self.metadata):
            original = path.read_bytes()
            path.write_bytes(b'X' * len(original))
            with self.assertRaises(ValueError):
                self.activate()
            self.assert_pair(self.config.old_env, self.config.old_policy)
            path.write_bytes(original)

    def collect(self, absent=None):
        row = self.root['owners'][1]
        if absent is None:
            absent = {row['owner']: row['absenceRaw']}
        return activation.collect_root(self.base, self.batch, self.snapshots, self.digest,
                                       inventory.encoded(self.db), inventory.encoded(absent))

    def test_collection_replays_identical_bytes_across_apply_and_reverse(self):
        raw = self.collect()
        self.assertEqual(activation.load(raw)['owners'], sorted(self.root['owners'], key=lambda x: x['owner']))
        self.assert_pair(self.config.old_env, self.config.old_policy)
        args = self.base, self.batch, self.snapshots, self.digest, raw, inventory.encoded(self.db)
        self.assertEqual(activation.activate(*args), 'activated_fenced')
        self.assertEqual(self.collect(), raw)
        self.assertEqual(activation.activate(*args, rollback=True), 'restored_fenced')
        self.assertEqual(self.collect(), raw)

    def test_collection_never_invents_or_discards_absence_evidence(self):
        row = self.root['owners'][1]
        good = {row['owner']: row['absenceRaw']}
        for supplied in ({}, {**good, str(uuid.uuid4()): row['absenceRaw']},
                         {**good, self.owner: row['absenceRaw']}, {row['owner']: row['absenceRaw'] + ' '}):
            with self.assertRaises(ValueError):
                self.collect(supplied)
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def test_collection_rejects_stray_and_missing_files_and_changed_binding(self):
        for path in (self.image, self.metadata):
            moved = self.base / 'hold'
            path.rename(moved)
            with self.assertRaises(ValueError):
                self.collect()
            moved.rename(path)
        extra = self.image.parent / (self.root['owners'][1]['owner'] + '.img')
        extra.touch(mode=0o600)
        with self.assertRaises(ValueError):
            self.collect()
        extra.unlink()
        data = activation.load(self.metadata.read_bytes())
        next(iter(data['projects'].values()))['uid'] += 1
        self.metadata.write_bytes(inventory.encoded(data))
        with self.assertRaises(ValueError):
            self.collect()
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def test_collected_bytes_cannot_authorize_changed_image(self):
        raw = self.collect()
        self.image.write_bytes(b'x' * 512)
        with self.assertRaises(ValueError):
            activation.activate(self.base, self.batch, self.snapshots, self.digest, raw, inventory.encoded(self.db))
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def test_inventory_and_reversal_for_300_owners_with_one_shared_pool_each(self):
        # The fixture scales MiB to bytes and mocks host checks. This exercises
        # inventory, accounting and recovery, not ext4 or hosting throughput.
        self.db['owners'].pop()
        self.db['userIds'].pop()
        for index in range(1, 300):
            owner, generation, project = (str(uuid.uuid4()) for _ in range(3))
            uid = 30000 + index
            manifest = {'owner': owner, 'generation': generation, 'quota_mib': 512,
                        'state': 'ready', 'projects': {project: {'uid': uid, 'state': 'ready'}}}
            self.db['userIds'].append(owner)
            self.db['owners'].append(dict(
                self.db['owners'][0], owner=owner, kind='unchanged_allocated',
                targetGeneration=generation, projects=[{'id': project, 'uid': uid, 'storageMb': 512}],
                sourceQuotaMb=512, transaction=None, planHash=None))
            image = self.image.parent / (owner + '.img')
            metadata = self.metadata.parent / (owner + '.json')
            image.write_bytes(hashlib.sha256(owner.encode()).digest() * 16)
            metadata.write_bytes(inventory.encoded(manifest))
            image.chmod(0o600)
            metadata.chmod(0o600)
        self.record_existing_export()
        raw, db = self.collect({}), inventory.encoded(self.db)
        summary = activation.validate_cutover(self.config, raw, db)
        self.assertEqual((summary.owner_count, summary.project_count, summary.total_committed_mib),
                         (300, 300, 153600))
        args = self.base, self.batch, self.snapshots, self.digest, raw, db
        self.assertEqual(activation.activate(*args), 'activated_fenced')
        self.assertEqual(self.collect({}), raw)
        self.assertEqual(activation.activate(*args, rollback=True), 'restored_fenced')
        self.assert_pair(self.config.old_env, self.config.old_policy)

    def relocate(self, restore=False):
        return retention.relocate(self.base, self.batch, self.snapshots, self.digest,
                                  inventory.encoded(self.root), inventory.encoded(self.db), restore=restore)

    def test_retention_interruptions_replay_both_directions(self):
        vault = self.base / ('.quota-retained-' + self.batch)
        original = next(self.image.parent.glob('.quota-old-*.img'))
        metadata = next(self.metadata.parent.glob('.quota-old-*.json'))
        fingerprint = [(p.stat().st_ino, p.read_bytes()) for p in (original, metadata)]
        self.activate()
        move = publication.rename_noreplace

        def interrupt(*args, **kwargs):
            move(*args, **kwargs)
            raise InterruptedError()

        for restore in (False, True):
            with patch.object(publication, 'rename_noreplace', side_effect=interrupt):
                with self.assertRaises(InterruptedError):
                    self.relocate(restore)
            self.assertEqual(list(vault.iterdir()), [vault / original.name])
            with self.assertRaises(ValueError):
                self.activate(rollback=True)
            result = 'originals_returned_fenced' if restore else 'originals_retained_fenced'
            for _ in range(2):
                self.assertEqual(self.relocate(restore), result)
            for path, expected in zip((original, metadata), fingerprint):
                current = path if restore else vault / path.name
                self.assertEqual((current.stat().st_ino, current.read_bytes()), expected)
                self.assertEqual(path.exists(), restore)
            self.assert_pair(self.config.new_env, self.config.new_policy)
        self.assertEqual(self.activate(rollback=True), 'restored_fenced')

    def test_retention_requires_verified_settings_and_exact_receipts(self):
        with self.assertRaises(ValueError):
            self.relocate()
        self.activate()
        self.env.write_bytes(self.config.new_env + b'# drift\n')
        with self.assertRaises(ValueError):
            self.relocate()
        self.env.write_bytes(self.config.new_env)
        self.db['owners'][0]['planHash'] = 'e' * 64
        with self.assertRaises(ValueError):
            self.relocate()
        self.assertFalse((self.base / ('.quota-retained-' + self.batch)).exists())

    def test_refuse_tampering_or_duplicate_retained_files(self):
        self.activate()
        self.relocate()
        vault = self.base / ('.quota-retained-' + self.batch)
        image = next(vault.glob('*.img'))
        duplicate = self.image.parent / image.name
        duplicate.write_bytes(image.read_bytes())
        with self.assertRaises(ValueError):
            self.relocate(True)
        duplicate.unlink()
        image.write_bytes(b'X' * 1200)
        with self.assertRaises(ValueError):
            self.relocate(True)
        self.assertEqual(len(list(vault.iterdir())), 2)
        self.assert_pair(self.config.new_env, self.config.new_policy)

    def test_reject_untrusted_retention_directory(self):
        self.activate()
        vault = self.base / ('.quota-retained-' + self.batch)
        vault.symlink_to(self.snapshots)
        with self.assertRaises(OSError):
            self.relocate()
        vault.unlink()
        vault.mkdir(mode=0o700)
        vault.chmod(0o755)
        with self.assertRaises(ValueError):
            self.relocate()
        vault.chmod(0o700)
        (vault / 'unexpected').touch()
        with self.assertRaises(ValueError):
            self.relocate()
        self.assert_pair(self.config.new_env, self.config.new_policy)

    def test_completed_rollback_retains_candidate_without_replacing_active_files(self):
        args = (self.base, self.batch, self.snapshots, self.digest,
                inventory.encoded(self.root), inventory.encoded(self.db))
        self.activate()
        with self.assertRaises(ValueError):
            retention.relocate(*args, rolled_back=True)
        self.activate(rollback=True)
        with self.assertRaises(ValueError):
            retention.relocate(*args, rolled_back=True)
        with publication.Publication(self.base, batch=(self.batch, self.owner)) as publisher:
            self.assertEqual(publisher.rollback(), 'rolled_back_fenced')
        restored = self.metadata.read_bytes()
        vault = self.base / ('.quota-retained-' + self.batch)
        for _ in range(2):
            self.assertEqual(retention.relocate(*args, rolled_back=True), 'candidates_retained_fenced')
        self.assertEqual(list(self.image.parent.iterdir()), [self.image])
        self.assertEqual(set(os.listdir(self.metadata.parent)), {self.metadata.name, '.writer.lock'})
        self.assertEqual(self.image.read_bytes(), b'o' * 1200)
        self.assertEqual(next(vault.glob('*.img')).read_bytes(), b'n' * 512)
        self.assertEqual(self.metadata.read_bytes(), restored)
        self.assertEqual(next(vault.glob('*.json')).read_bytes(), restored)
        with self.assertRaises(ValueError):
            self.relocate()
        self.assertEqual(retention.relocate(*args, rolled_back=True, restore=True), 'candidates_returned_fenced')
        self.assertEqual(list(vault.iterdir()), [])
        self.assert_pair(self.config.old_env, self.config.old_policy)


if __name__ == '__main__':
    unittest.main()
