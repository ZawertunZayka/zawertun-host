"""Broker startup must reject ambiguous storage before the first loop mount."""
import contextlib
import pathlib
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'scripts'))
import shared_account_storage as pools


class AccountBootTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = pathlib.Path(temp.name).resolve()
        self.engine = pools.SharedAccountStorage(self.base)
        for directory in ('account-meta', 'account-images', 'accounts'):
            (self.base / directory).mkdir(mode=0o700)
        self.owners = sorted(str(uuid.uuid4()) for _ in range(2))
        self.rows = {}
        for owner in self.owners:
            self.rows[owner] = {'owner': owner, 'quota_mib': 512, 'state': 'ready', 'projects': {}}
            self.engine.metadata_path(owner).touch(mode=0o600)
            self.engine.image(owner).touch(mode=0o600)
        for tool in (patch.object(self.engine, 'locked', return_value=contextlib.nullcontext()),
                     patch.object(self.engine, 'read', side_effect=lambda owner, **kw: self.rows[owner]),
                     patch.object(pools, 'MIB', 1)):
            tool.start()
            self.addCleanup(tool.stop)
        for owner in self.owners:
            self.engine.image(owner).write_bytes(bytes(512))

    def refuse_before_mount(self):
        with patch.object(pools, 'mount_image') as mount:
            with self.assertRaises((ValueError, pools.PoolRecoveryRequired)):
                self.engine.restore_accounts()
            mount.assert_not_called()

    def test_bad_last_capacity_prevents_partial_restore(self):
        self.engine.image(self.owners[-1]).write_bytes(bytes(511))
        self.refuse_before_mount()

    def test_untracked_images_including_retained_copy_block_boot(self):
        for prefix in ('', '.quota-old-', '.quota-'):
            extra = self.base / 'account-images' / (prefix + str(uuid.uuid4()) + '.img')
            extra.touch(mode=0o600)
            self.refuse_before_mount()
            extra.unlink()

    def test_pending_marker_and_dangling_marker_block_restore(self):
        marker = self.base / '.account-migration.pending'
        marker.touch()
        self.refuse_before_mount()
        marker.unlink()
        marker.symlink_to('absent')
        self.refuse_before_mount()

    def test_duplicate_project_even_when_one_binding_is_pending(self):
        project = str(uuid.uuid4())
        for owner in self.owners:
            self.rows[owner]['projects'][project] = {'uid': 23001, 'state': 'ready'}
        self.refuse_before_mount()
        self.rows[self.owners[-1]]['projects'][project]['state'] = 'pending'
        self.refuse_before_mount()

    def test_routing_snapshot_only_includes_ready_projects(self):
        owner = self.owners[0]
        ready, pending = str(uuid.uuid4()), str(uuid.uuid4())
        self.rows[owner]['projects'] = {ready: {'uid': 23001, 'state': 'ready'},
                                       pending: {'uid': 23002, 'state': 'pending'}}
        self.rows[self.owners[-1]]['state'] = 'retiring'
        rows, routes = self.engine._boot_inventory()
        self.assertEqual(rows, [self.rows[owner]])
        self.assertEqual(routes, {ready: owner})
