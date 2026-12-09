"""Bounded shared-account backup format checks; no mounts or production paths."""
import gzip
import hashlib
import importlib.util
import io
import json
import pathlib
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'scripts' / 'migration-verify.py'
SPEC = importlib.util.spec_from_file_location('shared_migration_verify', SCRIPT)
migration = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(migration)
OWNER = '11111111-2222-4333-8444-555555555555'
GENERATION = '22222222-2222-4333-8444-555555555555'
PROJECTS = ['33333333-2222-4333-8444-555555555555', '44444444-2222-4333-8444-555555555555']


class SharedMigrationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.base = pathlib.Path(temporary.name)
        self.root = self.base / 'snapshot'
        self.root.mkdir()
        self.data = self.base / 'data'
        self.data.mkdir()
        for name in ('images', 'account-images', 'account-meta', 'account-archives'):
            (self.data / name).mkdir(mode=0o700)
        self.image = self.data / 'account-images' / (OWNER + '.img')
        with self.image.open('wb') as output:
            output.truncate(64 * migration.MIB)
        self.image.chmod(0o600)
        self.meta = {'owner': OWNER, 'generation': GENERATION, 'quota_mib': 64, 'state': 'ready',
                     'projects': {p: {'uid': 1000, 'state': 'ready'} for p in PROJECTS}}
        self.save_metadata()
        for name in ('postgres.sql.gz', 'mariadb.sql.gz'):
            (self.root / name).write_bytes(gzip.compress(b'SELECT 1;\n'))
        (self.root / '.env').write_text('STORAGE_MODE=account\n')
        (self.root / 'docker-compose.yml').write_text('services: {}\n')
        (self.root / 'runtime-state.txt').write_text('')
        (self.root / 'active-services.txt').write_text('backend\n')
        (self.root / 'project-state.json').write_text(json.dumps([
            {'id': p, 'owner_id': OWNER, 'storage_mb': 64, 'execution_mode': 'static', 'status': 'running'}
            for p in PROJECTS]))
        self.archive('project-images.tar.gz', ['images'])
        self.archive_shared()
        (self.root / '.complete').touch()
        self.checksum()

    def save_metadata(self):
        path = self.data / 'account-meta' / (OWNER + '.json')
        path.write_text(json.dumps(self.meta))
        path.chmod(0o600)

    def archive(self, filename, paths):
        subprocess.run(['tar', '--sparse', '--owner=0', '--group=0', '--mode=u=rwX,go=', '-czf',
                        str(self.root / filename), '-C', str(self.data), *paths], check=True)

    def archive_shared(self):
        self.archive('account-storage.tar.gz', ['account-images', 'account-meta', 'account-archives'])

    def checksum(self):
        files = migration.inventory(self.root)
        (self.root / 'SHA256SUMS').write_text(''.join(
            f'{migration.digest(self.root / name)}  ./{name}\n' for name in sorted(files)))

    def test_shared_manifest_describes_two_projects_but_one_physical_image(self):
        migration.verify(self.root)
        manifest = migration.runtime_manifest(self.root, self.data / 'account-images')
        self.assertEqual(manifest['storageMode'], 'account')
        self.assertEqual(manifest['images'], [{'id': p, 'sizeMb': 64} for p in PROJECTS])
        required = 64 * migration.MIB + migration.RESTORE_RESERVE
        with patch.object(migration.shutil, 'disk_usage', return_value=SimpleNamespace(free=required + 65536)):
            migration.check_restore_capacity(self.root, self.base)
        with patch.object(migration.shutil, 'disk_usage', return_value=SimpleNamespace(free=required - 1)):
            with self.assertRaisesRegex(ValueError, 'Insufficient capacity'):
                migration.check_restore_capacity(self.root, self.base)

    def test_pending_manifest_or_binding_is_rejected(self):
        for target in ('account', 'project'):
            with self.subTest(target=target):
                self.meta['state'] = 'pending' if target == 'account' else 'ready'
                self.meta['projects'][PROJECTS[0]]['state'] = 'pending' if target == 'project' else 'ready'
                self.save_metadata()
                self.archive_shared()
                with self.assertRaisesRegex(ValueError, 'ready|pending'):
                    migration.check_content(self.root)

    def test_shared_binding_must_match_saved_owner_and_quota(self):
        rows = json.loads((self.root / 'project-state.json').read_text())
        rows[1]['owner_id'] = GENERATION
        (self.root / 'project-state.json').write_text(json.dumps(rows))
        with self.assertRaisesRegex(ValueError, 'owner, binding or quota'):
            migration.check_content(self.root)

    def test_forbidden_freeze_journal_is_not_silently_discarded(self):
        marker = self.data / 'account-meta' / ('.freeze-' + OWNER)
        marker.write_text(GENERATION + '\n')
        marker.chmod(0o600)
        self.archive_shared()
        with self.assertRaisesRegex(ValueError, 'pending recovery'):
            migration.check_content(self.root)

    def test_shared_archive_is_never_accepted_as_legacy_project_storage(self):
        (self.root / '.env').write_text('STORAGE_MODE=project\n')
        rows = json.loads((self.root / 'project-state.json').read_text())
        for row in rows:
            del row['owner_id']
        (self.root / 'project-state.json').write_text(json.dumps(rows))
        with self.assertRaisesRegex(ValueError, 'not allowed in legacy'):
            migration.check_content(self.root)

    def test_member_traversal_and_links_are_rejected(self):
        for name, kind in (('account-meta/../escape.json', tarfile.REGTYPE),
                           ('account-images/' + OWNER + '.img', tarfile.SYMTYPE)):
            with self.subTest(name=name):
                with tarfile.open(self.root / 'account-storage.tar.gz', 'w:gz') as archive:
                    member = tarfile.TarInfo(name)
                    member.type = kind
                    member.mode = 0o600
                    if kind == tarfile.SYMTYPE:
                        member.linkname = '/etc/shadow'
                    archive.addfile(member)
                with self.assertRaises(ValueError):
                    migration.check_content(self.root)

    def test_private_snapshot_requires_its_image_hash(self):
        archive = self.data / 'account-archives' / (PROJECTS[0] + '.img')
        with archive.open('wb') as output:
            output.truncate(64 * migration.MIB)
        archive.chmod(0o600)
        marker = archive.with_suffix('.retired')
        value = {'format': 'shared-account-snapshot-v1', 'project': PROJECTS[0], 'project_uid': 1000,
                 'owner': OWNER, 'account_generation': GENERATION, 'bytes': 64 * migration.MIB,
                 'sha256': migration.digest(archive), 'project_tree_sha256': 'a' * 64}
        marker.write_text(json.dumps(value))
        marker.chmod(0o600)
        self.archive_shared()
        migration.check_content(self.root)
        value['sha256'] = '0' * 64
        marker.write_text(json.dumps(value))
        self.archive_shared()
        with self.assertRaisesRegex(ValueError, 'checksum differs'):
            migration.check_content(self.root)


if __name__ == '__main__':
    unittest.main()
