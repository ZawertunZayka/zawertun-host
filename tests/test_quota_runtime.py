"""Simulate the broker and PostgreSQL boundary, exercise real private handoff files."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import quota_runtime as q


class RuntimeTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.evidence = Path(temp.name)
        self.fd = os.open(self.evidence, os.O_DIRECTORY | os.O_RDONLY)
        self.addCleanup(os.close, self.fd)
        self.batch = str(uuid4())
        self.owner, self.project = str(uuid4()), str(uuid4())
        self.php, self.sftp = 'a'*64, 'b'*64
        self.row = dict(network='f'*64, sftp_network='e'*64, sftp_network_name='zawertun-sftp',
                        sftp_port=22001, owner=self.owner, uid=1000, project=self.project, container=self.php,
                        image='sha256:'+'1'*64, generation=str(uuid4()), sftp=self.sftp,
                        sftp_image='sha256:'+'2'*64, sftp_generation=str(uuid4()))
        self.active = {self.php, self.sftp}
        self.calls = []
        self.failure = None
        self.extra = []
        for tool in (patch.object(q, 'approved', return_value=[self.row]),
                     patch.object(q, 'runtime', side_effect=self.api),
                     patch.object(q, 'docker', side_effect=self.ps),
                     patch.object(q, 'closure', return_value='broker_verified'),
                     patch('quota_config_snapshot.private_file')):
            tool.start()
            self.addCleanup(tool.stop)

    def ps(self, *args):
        self.assertEqual(args[0], 'ps')
        return ('\n'.join(['1 zh-postgres', '2 zh-mariadb', '3 zh-runtime',
                          *(cid+' zh-test' for cid in self.active), *self.extra])+'\n').encode()

    def api(self, path, *, mutate=False):
        if path == 'json':
            rows = []
            for cid, kind in ((self.php, 'p'), (self.sftp, 'sftp')):
                labels = {'zawertun.project': self.project}
                if kind == 'p':
                    labels['zawertun.owner'] = self.owner
                rows.append(dict(Id=cid, Names=['/zh-'+kind+'-'+self.project], Labels=labels,
                                 State='running' if cid in self.active else 'exited'))
            return rows
        cid, op = path.split('/')
        if mutate:
            self.calls.append((cid, op))
            if op == 'start':
                self.active.add(cid)
            else:
                self.assertEqual(op, 'stop?t=9')
                self.active.remove(cid)
            if cid == self.failure:
                raise TimeoutError('Lost response after commit')
            return
        self.assertEqual(op, 'json')
        row = next(item for item in self.api('json') if item['Id'] == cid)
        settings = dict(Networks={'zh-net-'+self.project:dict(NetworkID='f'*64),
                                  'zawertun-sftp':dict(NetworkID='e'*64)},
                        Ports={'2222/tcp':[dict(HostIp='127.0.0.1', HostPort='22001')]})
        return dict(Id=cid, Name=row['Names'][0], Config=dict(Labels=row['Labels']), NetworkSettings=settings,
                    Image='sha256:'+('1' if cid == self.php else '2')*64,
                    State=dict(Running=cid in self.active, Status=row['State']))

    def phase(self, action):
        return q.handoff(self.fd, action, self.batch, 'apply', 'snapshot', self.evidence,
                         getattr(self, 'digest', None))

    def capture(self):
        self.digest = self.phase('capture')['runtime_sha256']
        self.assertEqual((self.evidence / q.MANIFEST).stat().st_mode & 0o777, 0o600)

    def test_order_and_no_second_replay_after_completion(self):
        self.capture()
        self.assertEqual(self.phase('drain'), dict(stopped=2))
        self.assertEqual(self.phase('resume'), dict(started=2, verified_running=2))
        self.assertEqual(self.calls, [(self.sftp, 'stop?t=9'), (self.php, 'stop?t=9'),
                                     (self.php, 'start'), (self.sftp, 'start')])
        self.active.clear()
        for action in ('resume', 'drain'):
            with self.assertRaises(ValueError):
                self.phase(action)
        self.assertEqual(len(self.calls), 4)

    def test_cancelled_cutover_needs_source_proofs_and_keeps_inactive_sftp_off(self):
        self.active.remove(self.sftp)
        self.capture()
        self.phase('drain')
        args = (self.fd, 'resume', self.batch, 'abort', 'snapshot', self.evidence, self.digest)
        proofs = ('journal', 'inputs', 'plan')
        with patch.object(q, 'cancellation', return_value=dict(broker_verified=False)) as check:
            for partial in ((), proofs[:2], ('', *proofs[1:])):
                with self.assertRaises(ValueError):
                    q.handoff(*args, abort_proofs=partial)
            check.assert_not_called()
            with self.assertRaises(ValueError):
                q.handoff(*args, abort_proofs=proofs)
            self.assertEqual(self.active, set())
            check.return_value = dict(broker_verified=True)
            self.assertEqual(q.handoff(*args, abort_proofs=proofs), dict(started=1, verified_running=1))
            check.assert_called_with('verify-broker', self.batch, self.evidence, 'snapshot', *proofs,
                                     required_bindings={self.project: (self.owner, 1000)})
        q.closure.assert_not_called()
        self.assertEqual(self.active, {self.php})

    def test_changed_approval_during_storage_verification_prevents_first_start(self):
        self.capture()
        self.phase('drain')
        def change(*args, required_bindings):
            self.assertEqual(required_bindings, {self.project: (self.owner, 1000)})
            self.row['uid'] = 23001
            return 'broker_verified'
        q.closure.side_effect = change
        with self.assertRaisesRegex(ValueError, 'approval changed'):
            self.phase('resume')
        self.assertEqual(self.active, set())

    def test_ambiguous_or_invalid_project_identity_blocks_capture(self):
        for uid in (0, True, 1001, 90000, None):
            with patch.dict(self.row, uid=uid), self.assertRaises(ValueError):
                self.capture()
        with self.assertRaisesRegex(ValueError, 'Ambiguous project'):
            q.inventory([self.row, self.row], self.api('json'))

    def test_runtime_requires_exact_project_owner_and_uid_in_mounted_inventory(self):
        from quota_boot import verify_runtime_bindings
        expected = {self.owner: {'projects': {self.project: dict(uid=1000, state='ready')}}}
        verify_runtime_bindings(expected, {self.project: (self.owner, 1000)})
        for project, owner, uid in ((str(uuid4()), self.owner, 1000), (self.project, str(uuid4()), 1000),
                                    (self.project, self.owner, 23001)):
            with self.assertRaisesRegex(ValueError, 'binding mismatch'):
                verify_runtime_bindings(expected, {project: (owner, uid)})

    def test_port_or_network_mismatch_blocks_capture(self):
        for change in (dict(sftp_port=22002), dict(network='0'*64), dict(sftp_network='1'*64)):
            with patch.dict(self.row, change), self.assertRaises(ValueError):
                self.capture()
        self.assertFalse((self.evidence / q.MANIFEST).exists())

    def test_inactive_sftp_and_inactive_projects_remain_off(self):
        self.active.remove(self.sftp)
        self.capture()
        self.phase('drain')
        self.phase('resume')
        self.assertEqual(self.active, {self.php})
        self.assertEqual(q.inventory([], [{**row, 'State':'exited'} for row in self.api('json')]), ({}, set()))

    def test_lost_start_response_does_not_duplicate_a_running_project(self):
        self.capture()
        self.phase('drain')
        self.failure = self.php
        with self.assertRaises(TimeoutError):
            self.phase('resume')
        self.assertEqual(self.phase('resume')['started'], 1)
        self.assertEqual(self.calls.count((self.php, 'start')), 1)

    def test_drift_wrong_digest_missing_broker_and_active_panel_block_changes(self):
        self.capture()
        self.extra.append('4 zh-backend')
        with self.assertRaises(ValueError):
            self.phase('drain')
        self.extra.clear()
        with patch.object(self, 'digest', '0'*64), self.assertRaises(ValueError):
            self.phase('drain')
        self.assertEqual(self.calls, [])
        self.phase('drain')
        for change in (dict(uid=23001), dict(generation=str(uuid4())), dict(owner=str(uuid4())), dict(container='c'*64),
                       dict(image='sha256:'+'a'*64), dict(sftp_generation=str(uuid4()))):
            with patch.dict(self.row, change), self.assertRaises(ValueError):
                self.phase('resume')
        q.closure.return_value = 'pending'
        with self.assertRaises(ValueError):
            self.phase('resume')
        self.assertEqual(self.active, set())

    def test_no_unapproved_workloads_and_no_resume_without_drain_confirmation(self):
        with self.assertRaises(ValueError):
            q.inventory([], self.api('json'))
        self.capture()
        with self.assertRaises(FileNotFoundError):
            self.phase('resume')
        self.active.remove(self.php)
        with self.assertRaises(ValueError):
            self.phase('drain')
        self.assertEqual(self.calls, [])
