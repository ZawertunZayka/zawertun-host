"""Pure external-inventory consistency; never asserts real filesystem readiness."""
import copy
from dataclasses import replace
import hashlib
import json
import pathlib
import sys
import unittest
import uuid
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
from quota_config_plan import plan_quota_config
import quota_cutover_plan as cutover


def encoded(data):
    return json.dumps(data, separators=(',', ':')).encode()


class QuotaCutoverTest(unittest.TestCase):
    def setUp(self):
        source = b'STORAGE_MODE=account\nUSER_STORAGE_MB=1200\nMAX_PROJECTS=5\nHOST_DISK_RESERVE_MB=5120\n'
        self.config = plan_quota_config(source + b'SECRET="synthetic-secret"\n', source)
        owner, absent, project, generation, transaction = (str(uuid.uuid4()) for _ in range(5))
        raw = json.dumps({'format': 'account-pool-absent-v1', 'owner': absent, 'transaction': transaction,
                          'sourceConfigSha256': self.config.old_env_sha256, 'sourceQuotaMb': 1200,
                          'poolAbsent': True, 'manifestAbsent': True, 'bindingsAbsent': True}, separators=(',', ':'))
        self.root = {'format': 'quota-root-inventory-v1', 'complete': True, 'owners': [
            {'owner': owner, 'manifest': {'owner': owner, 'generation': generation, 'quota_mib': 512, 'state': 'ready', 'projects': {project: {'uid': 23001, 'state': 'ready'}}}},
            {'owner': absent, 'absenceRaw': raw}]}
        def summary(identity, kind, tx, gen, absence_hash, projects, reservations):
            return {'owner': identity, 'kind': kind, 'planHash': 'a'*64, 'transaction': tx, 'targetGeneration': gen,
                    'sourceQuotaMb': 1200, 'targetQuotaMb': 512, 'sourceConfigSha256': self.config.old_env_sha256,
                    'sourceAbsenceSha256': absence_hash, 'projects': projects, 'approvedReservations': reservations}
        self.db = {'format': 'quota-db-summaries-v1', 'complete': True, 'userIds': [owner, absent], 'owners': [
            summary(owner, 'allocated', str(uuid.uuid4()), generation, None, [{'id': project, 'uid': 23001, 'storageMb': 512}], []),
            summary(absent, 'unallocated', transaction, None, hashlib.sha256(raw.encode()).hexdigest(), [], [{'id': str(uuid.uuid4()), 'reservedStorageMb': 512}])]}

    def run_plan(self, root=None, db=None, config=None):
        return cutover.validate_cutover(config or self.config, encoded(root or self.root), encoded(db or self.db))

    def test_valid_allocated_and_absent_batch_is_consistency_only(self):
        result = self.run_plan()
        self.assertEqual((result.owner_count, result.allocated_owner_count, result.unallocated_owner_count), (2, 1, 1))
        self.assertEqual(result.project_count, 1)
        self.assertEqual(result.approved_reservation_count, 1)
        self.assertEqual(result.declared_account_image_mib, 512)
        self.assertEqual(result.reserved_owner_count, 1)
        self.assertEqual(result.declared_reserved_account_mib, 512)
        self.assertEqual(result.total_committed_mib, 1024)
        self.assertFalse(result.readiness)
        self.assertFalse(result.attestation_verified)
        self.assertTrue(result.consistency_only)
        self.assertNotIn('synthetic-secret', repr(result))

    def test_no_missing_or_duplicate_owner_user_or_project(self):
        mutations = []
        db = copy.deepcopy(self.db); db['userIds'].pop(); mutations.append((self.root, db))
        root = copy.deepcopy(self.root); root['owners'].pop(); mutations.append((root, self.db))
        db = copy.deepcopy(self.db); db['owners'].append(db['owners'][0]); mutations.append((self.root, db))
        db = copy.deepcopy(self.db); db['userIds'].append(db['userIds'][0]); mutations.append((self.root, db))
        db = copy.deepcopy(self.db); db['owners'][0]['projects'] *= 2; mutations.append((self.root, db))
        for root, db in mutations:
            with self.assertRaises(ValueError):
                self.run_plan(root, db)

    def test_mixed_pool_or_old_dbquota_or_uid_or_reservation_refused(self):
        for path, value in ((('root', 'quota'), 1200), (('db', 'quota'), 1200), (('db', 'uid'), 23002), (('db', 'reservation'), 1200)):
            root, db = copy.deepcopy(self.root), copy.deepcopy(self.db)
            if path == ('root', 'quota'): root['owners'][0]['manifest']['quota_mib'] = value
            elif path == ('db', 'quota'): db['owners'][0]['projects'][0]['storageMb'] = value
            elif path == ('db', 'uid'): db['owners'][0]['projects'][0]['uid'] = value
            else: db['owners'][1]['approvedReservations'][0]['reservedStorageMb'] = value
            with self.assertRaises(ValueError):
                self.run_plan(root, db)

    def test_absence_must_be_explicit_matching_and_not_inferred_from_sql(self):
        for field, value in (('poolAbsent', False), ('manifestAbsent', 1), ('sourceQuotaMb', 512), ('sourceConfigSha256', 'f'*64), ('transaction', str(uuid.uuid4()))):
            root, db = copy.deepcopy(self.root), copy.deepcopy(self.db)
            raw = json.loads(root['owners'][1]['absenceRaw']); raw[field] = value
            root['owners'][1]['absenceRaw'] = encoded(raw).decode()
            db['owners'][1]['sourceAbsenceSha256'] = hashlib.sha256(root['owners'][1]['absenceRaw'].encode()).hexdigest()
            with self.assertRaises(ValueError):
                self.run_plan(root, db)
        root = copy.deepcopy(self.root); del root['owners'][1]['absenceRaw']
        with self.assertRaises(ValueError): self.run_plan(root)

    def test_unchanged_owners_require_no_fabricated_plan(self):
        db = copy.deepcopy(self.db)
        for row in db['owners']:
            row['kind'] = 'unchanged_' + row['kind']
            row['planHash'] = row['transaction'] = None
            row['sourceQuotaMb'] = 512
        db['owners'][1]['approvedReservations'] = []
        self.assertEqual(self.run_plan(db=db).owner_count, 2)
        db['owners'][0]['planHash'] = 'a'*64
        with self.assertRaises(ValueError): self.run_plan(db=db)
        db['owners'][0]['planHash'] = None
        db['owners'][1]['approvedReservations'] = self.db['owners'][1]['approvedReservations']
        with self.assertRaises(ValueError): self.run_plan(db=db)

    def test_strict_booleans_unknown_fields_and_fabricated_config_refused(self):
        for side in ('root', 'db'):
            root, db = copy.deepcopy(self.root), copy.deepcopy(self.db)
            (root if side == 'root' else db)['complete'] = 1
            with self.assertRaises(ValueError): self.run_plan(root, db)
        db = copy.deepcopy(self.db); db['owners'][0]['targetQuotaMb'] = True
        with self.assertRaises(ValueError): self.run_plan(db=db)
        root = copy.deepcopy(self.root); root['surprise'] = True
        with self.assertRaises(ValueError): self.run_plan(root=root)
        with self.assertRaises(ValueError):
            self.run_plan(config=replace(self.config, new_env=self.config.new_env.replace(b'USER_STORAGE_MB=512', b'USER_STORAGE_MB=1200')))

    def test_bounds_duplicate_json_keys_and_secret_free_error(self):
        for raw in (b'{"format":"quota-root-inventory-v1","complete":true,"complete":true,"owners":[]}', b'x'*(cutover.MAX_BYTES+1), b'\xff'):
            with self.assertRaises(ValueError) as caught:
                cutover.validate_cutover(self.config, raw, encoded(self.db))
            self.assertNotIn('synthetic-secret', str(caught.exception))
        db = copy.deepcopy(self.db); db['userIds'] = [str(uuid.uuid4()) for _ in range(cutover.MAX_OWNERS+1)]
        with self.assertRaises(ValueError): self.run_plan(db=db)

    def test_bad_generation_hash_canonical_absence_and_image_budget_refused(self):
        db = copy.deepcopy(self.db)
        db['owners'][0]['targetGeneration'] = str(uuid.uuid4())
        with self.assertRaises(ValueError): self.run_plan(db=db)
        db = copy.deepcopy(self.db); db['owners'][0]['planHash'] = 'not-a-hash'
        with self.assertRaises(ValueError): self.run_plan(db=db)
        root, db = copy.deepcopy(self.root), copy.deepcopy(self.db)
        root['owners'][1]['absenceRaw'] = json.dumps(json.loads(root['owners'][1]['absenceRaw']), indent=2)
        db['owners'][1]['sourceAbsenceSha256'] = hashlib.sha256(root['owners'][1]['absenceRaw'].encode()).hexdigest()
        with self.assertRaises(ValueError): self.run_plan(root, db)
        root = {'format': 'quota-root-inventory-v1', 'complete': True, 'owners': []}
        db = {'format': 'quota-db-summaries-v1', 'complete': True, 'userIds': [], 'owners': []}
        for _ in range(321):
            owner, gen = str(uuid.uuid4()), str(uuid.uuid4())
            root['owners'].append({'owner': owner, 'manifest': {'owner': owner, 'generation': gen, 'quota_mib': 512, 'state': 'ready', 'projects': {}}})
            row = copy.deepcopy(self.db['owners'][0]); row.update(owner=owner, transaction=str(uuid.uuid4()), targetGeneration=gen, projects=[])
            db['owners'].append(row); db['userIds'].append(owner)
        with self.assertRaises(ValueError): self.run_plan(root, db)

    def test_unallocated_reservations_consume_one_account_budget_each(self):
        db = copy.deepcopy(self.db)
        db['owners'][1]['approvedReservations'].append({'id': str(uuid.uuid4()), 'reservedStorageMb': 512})
        result = self.run_plan(db=db)
        self.assertEqual(result.approved_reservation_count, 2)
        self.assertEqual(result.reserved_owner_count, 1)
        self.assertEqual(result.total_committed_mib, 1024)
        root = {'format': 'quota-root-inventory-v1', 'complete': True, 'owners': []}
        db = {'format': 'quota-db-summaries-v1', 'complete': True, 'userIds': [], 'owners': []}
        for _ in range(321):
            owner, transaction = str(uuid.uuid4()), str(uuid.uuid4())
            attestation = json.loads(self.root['owners'][1]['absenceRaw'])
            attestation.update(owner=owner, transaction=transaction)
            raw = encoded(attestation).decode()
            root['owners'].append({'owner': owner, 'absenceRaw': raw})
            row = copy.deepcopy(self.db['owners'][1]); row.update(owner=owner, transaction=transaction, sourceAbsenceSha256=hashlib.sha256(raw.encode()).hexdigest(), approvedReservations=[{'id': str(uuid.uuid4()), 'reservedStorageMb': 512}])
            db['owners'].append(row); db['userIds'].append(owner)
        with self.assertRaises(ValueError): self.run_plan(root, db)

    def test_pure_validator_no_file_operations_or_input_mutation(self):
        from unittest.mock import patch
        old_root, old_db = copy.deepcopy(self.root), copy.deepcopy(self.db)
        with patch('builtins.open', side_effect=AssertionError('unexpected I/O')):
            self.run_plan()
        self.assertEqual(self.root, old_root)
        self.assertEqual(self.db, old_db)


if __name__ == '__main__':
    unittest.main()
