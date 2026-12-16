"""Private SQL phase orchestration with real evidence files and inert process boundaries."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
from types import SimpleNamespace

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import quota_pg_worker as worker
import quota_pg_step as step
import quota_activate
from quota_inputs import export
from quota_images import run as publish
from test_quota_config_activation import ActivationFixture
from test_quota_images import ImageBatchTest as _Images
from test_quota_cutover_plan import encoded


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


class PhaseTest(ActivationFixture,unittest.TestCase):
    configure_source = _Images.configure_source
    save = _Images.save
    prepare = _Images.prepare

    def setUp(self):
        super().setUp()
        self.prepare(1)
        # Re-export the same fixture for the supported database name.
        (self.snapshots/'inputs.json').unlink()
        inputs = export(self.batch,self.snapshots,self.digest,'zawertun','verified')
        self.args = (*self.args[:-1],inputs)
        doc = json.loads((self.snapshots/'inputs.json').read_bytes())
        doc['format']='quota-maintenance-v1'
        doc['plans']=[dict(input=doc['plans'][0],hash=self.db['owners'][0]['planHash'])]
        self.plan=encoded(doc)
        self.summary=encoded(self.db)
        self.proof=lambda direction: sha('\n'.join(('quota-verified-v1',self.batch,direction,
                                                     self.config.old_env_sha256,sha(self.summary))).encode()).encode()
        self.calls=[]
        def execute(sock,db,action,raw,summary):
            self.calls.append(action)
            if action=='prepare':
                self.assertEqual(raw,(self.snapshots/'inputs.json').read_bytes())
                return self.plan
            self.assertEqual(raw,self.plan)
            if action=='apply':
                return self.summary
            if action=='verify-source':
                return sha('\n'.join(('quota-source-v1',self.batch,self.config.old_env_sha256,
                                       sha(self.plan))).encode()).encode()
            self.assertEqual(summary,self.summary)
            if action=='rollback':
                return b'rolled_back'
            return self.proof(action.removeprefix('verify-'))
        for stub in (patch.object(step.shutil,'disk_usage',return_value=SimpleNamespace(free=20*1024**3)),
                     patch.object(step,'verify_kit',return_value='123'),
                     patch.object(step,'require_fence'),
                     patch.object(step,'workspace',return_value=contextlib.nullcontext((None,None))),
                     patch.object(step,'cluster',return_value=contextlib.nullcontext()),
                     patch.object(step,'execute',side_effect=execute)):
            stub.start()
            self.addCleanup(stub.stop)

    def invoke(self,action):
        plan = None if action=='prepare' else sha(self.plan)
        summary = sha(self.summary) if action in ('verify-apply','rollback') else None
        return step.run(action,self.batch,self.snapshots,'0'*64,*self.args[2:],plan,summary)

    def test_apply_requires_publication_and_rollback_requires_configuration_reversal(self):
        self.assertEqual(self.invoke('prepare')['sha256'],sha(self.plan))
        with self.assertRaises(ValueError):
            self.invoke('apply')
        publish('publish',*self.args)
        self.assertEqual(self.invoke('apply')['sha256'],sha(self.summary))
        with self.assertRaises((ValueError,FileNotFoundError)):
            self.invoke('rollback')
        args=(self.batch,self.snapshots,self.digest,sha(self.plan),sha(self.summary))
        quota_activate.run('apply',*args)
        self.invoke('verify-apply')
        with self.assertRaises(ValueError):
            self.invoke('rollback')
        quota_activate.run('rollback',*args)
        self.invoke('rollback')
        self.assertEqual(self.calls,['prepare','apply','verify-apply','rollback','verify-rollback'])
        self.assertEqual(publish('rollback',*self.args)['moved'],1)
        self.assertTrue(self.marker.exists())

    def test_verify_source_selects_cancellation_and_blocks_future_apply(self):
        self.invoke('prepare')
        publish('publish',*self.args)
        self.invoke('verify-source')
        with self.assertRaises(ValueError):
            self.invoke('apply')
        self.assertEqual(self.calls,['prepare','verify-source'])

    def test_disk_reserve_refuses_start_before_any_sql(self):
        step.shutil.disk_usage.return_value.free=0
        with self.assertRaisesRegex(ValueError,'disk reserve'):
            self.invoke('prepare')
        step.cluster.assert_not_called()

    def test_drift_and_missing_offline_fence_block_pg_start(self):
        step.require_fence.side_effect=ValueError('writers')
        with self.assertRaisesRegex(ValueError,'writers'):
            self.invoke('prepare')
        step.require_fence.side_effect=None
        self.image.write_bytes(b'X'*1200)
        with self.assertRaises(ValueError):
            self.invoke('prepare')
        step.cluster.assert_not_called()


del _Images


class HostGateTest(unittest.TestCase):
    def test_persistent_mask_and_inactivity_required_for_all_units(self):
        offline=b'ActiveState=inactive\nLoadState=masked\nUnitFileState=masked\n'
        ok=SimpleNamespace(stdout=offline)
        with patch.object(step.subprocess,'run',return_value=ok) as run:
            step.require_fence()
            self.assertEqual(run.call_count,3)
            for bad in (b'',offline.replace(b'inactive',b'active'),offline.replace(b'masked',b'masked-runtime')):
                run.side_effect=[ok,ok,SimpleNamespace(stdout=bad)]
                with self.assertRaises(ValueError):
                    step.require_fence()

    def test_cluster_identity_and_clean_shutdown_are_required_before_writing(self):
        import tempfile
        with tempfile.TemporaryDirectory() as home:
            data=Path(home)/'data'
            sockets=Path(home)/'socket'
            data.mkdir()
            sockets.mkdir()
            (data/'PG_VERSION').write_bytes(b'17\n')
            (data/'pg_tblspc').mkdir()
            state=b'Database system identifier: 123\nDatabase cluster state: shut down\n'
            info=SimpleNamespace(st_mode=0o40700,st_uid=70,st_gid=70)
            original=Path.lstat
            with patch.object(Path,'lstat',lambda path: info if path==data else original(path)), \
                 patch.object(worker,'postgres',return_value=state) as call:
                self.assertEqual(worker.check_cluster(data,sockets,'123'),'123')
                self.assertTrue(call.call_args.kwargs['readonly'])
                with self.assertRaises(ValueError):
                    worker.check_cluster(data,sockets,'444')
                call.return_value=state.replace(b'shut down',b'in production')
                with self.assertRaises(ValueError):
                    worker.check_cluster(data,sockets,'123')
                for blocker in ('standby.signal','recovery.signal','backup_label','postmaster.pid'):
                    (data/blocker).touch()
                    call.reset_mock()
                    with self.assertRaises(ValueError):
                        worker.check_cluster(data,sockets,'123')
                    call.assert_not_called()
                    (data/blocker).unlink()
