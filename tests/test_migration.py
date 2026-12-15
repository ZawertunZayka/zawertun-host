import gzip
import importlib.util
import io
import json
import pathlib
import shutil
import subprocess
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

SCRIPT = pathlib.Path(__file__).resolve().parents[1] / 'scripts' / 'migration-verify.py'
SPEC = importlib.util.spec_from_file_location('migration_verify', SCRIPT)
migration = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(migration)

PROJECT = 'e4e6d622-015d-43bd-969c-0858f447aa15'


class MigrationSnapshotTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        base = pathlib.Path(directory.name)
        self.snapshot = base / 'snapshot'
        self.snapshot.mkdir(mode=0o700)
        self.images = base / 'images'
        self.images.mkdir()
        image = self.images / (PROJECT + '.img')
        with image.open('wb') as stream:
            stream.truncate(64 * migration.MIB)
        subprocess.run(
            ['tar', '--sparse', '-czf', str(self.snapshot / 'project-images.tar.gz'), '-C', directory.name, 'images'],
            check=True,
        )
        self.keys = base / 'keys'
        self.keys.mkdir()
        (self.keys / 'authorized_keys').write_text('ssh-ed25519 YWJj test\n')
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'fixture',
                        '-f', self.keys / 'ssh_host_ed25519_key'], check=True)
        (self.snapshot / 'sftp-hostkeys').mkdir()
        self.volume = self.snapshot / 'sftp-hostkeys' / f'zh-sshkeys-{PROJECT}.tar.gz'
        subprocess.run(['tar', '-czf', str(self.volume), '-C', str(self.keys), '.'], check=True)
        for name in ('postgres.sql.gz', 'mariadb.sql.gz'):
            (self.snapshot / name).write_bytes(gzip.compress(b'SELECT 1;\n'))
        (self.snapshot / '.env').write_text('TEST_ENVIRONMENT=test\n')
        (self.snapshot / 'docker-compose.yml').write_text('services: {}\n')
        (self.snapshot / 'runtime-state.txt').write_text(f'zh-p-{PROJECT} running\nzh-sftp-{PROJECT} exited\n')
        (self.snapshot / 'active-services.txt').write_text('backend\n')
        (self.snapshot / 'project-state.json').write_text(json.dumps([
            {'id': PROJECT, 'storage_mb': 64, 'execution_mode': 'docker', 'status': 'running'},
        ]))
        (self.snapshot / '.complete').touch()
        self.checksum()

    def checksum(self):
        files = migration.inventory(self.snapshot)
        manifest = ''.join(f'{migration.digest(self.snapshot / name)}  ./{name}\n' for name in sorted(files))
        (self.snapshot / 'SHA256SUMS').write_text(manifest)

    def test_matching_hash_cannot_hide_broken_or_empty_sql_dump(self):
        for name in ('postgres.sql.gz', 'mariadb.sql.gz'):
            path = self.snapshot / name
            original = path.read_bytes()
            for data in (b'', gzip.compress(b''), original[:-1], original + original[:-4],
                         original[:-8] + bytes(8), b'invalid'):
                with self.subTest(name=name, length=len(data)):
                    path.write_bytes(data)
                    self.checksum()
                    with self.assertRaisesRegex(ValueError, 'SQL dump'):
                        migration.verify(self.snapshot)
            path.write_bytes(original)
        self.checksum()
        migration.verify(self.snapshot)

    def test_inventory_read_has_a_bound_derived_from_actual_files(self):
        manifest = self.snapshot / 'SHA256SUMS'
        with manifest.open('wb') as stream:
            stream.truncate(8 * migration.MIB)
        with self.assertRaisesRegex(ValueError, 'Invalid checksum inventory'):
            migration.verify(self.snapshot)

    def test_restored_inventory_checks_owner_and_all_project_fields(self):
        path = self.snapshot / 'project-state.json'
        row = json.loads(path.read_text())[0]
        self.assertNotIn('owner_id', migration.project_query(self.snapshot))
        self.assertEqual(migration.compare_projects(self.snapshot, io.BytesIO(path.read_bytes())), 1)
        (self.snapshot / '.env').write_text('STORAGE_MODE=account\n')
        self.assertIn("'owner_id',user_id", migration.project_query(self.snapshot))
        row['owner_id'] = '00112233-0000-0000-0000-000000000001'
        other = dict(row, id='00112233-0000-0000-0000-000000000002')
        path.write_text(json.dumps([row, other]))

        def compare(rows):
            return migration.compare_projects(self.snapshot, io.BytesIO(json.dumps(rows).encode()))

        self.assertEqual(compare([other, row]), 2)
        for key, value in [('owner_id', PROJECT), ('storage_mb', 128), ('status', 'stopped'),
                           ('execution_mode', 'static'), ('id', row['owner_id'])]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, 'differ'):
                compare([other, dict(row, **{key: value})])
        for rows in ([row], [row, row], [], [other, row, dict(row, id=row['owner_id'])]):
            with self.assertRaises(ValueError):
                compare(rows)
        with self.assertRaisesRegex(ValueError, 'exceeds limit'):
            migration.compare_projects(self.snapshot, io.BytesIO(b' ' * (migration.MIB + 1)))

    def test_tenant_database_inventory_rejects_injection_duplicates_and_excess(self):
        valid = b'p0123456789abx0123ab\npabcdef012345xfixture'
        self.assertEqual(migration.tenant_database_names(valid), valid.decode().splitlines())
        for invalid in (b'mysql', b'p0123456789abxabc;drop',
                        b'p0123456789abx0123ab\np0123456789abx0123ab', b'\xff'):
            with self.assertRaisesRegex(ValueError, 'Invalid tenant database'):
                migration.tenant_database_names(invalid)

    def test_verify_manifest_preserves_storage_size_and_container_states(self):
        migration.verify(self.snapshot)
        manifest = migration.runtime_manifest(self.snapshot, self.images)
        self.assertEqual(manifest['images'], [{'id': PROJECT, 'sizeMb': 64}])
        self.assertEqual(manifest['containers'], [
            {'id': PROJECT, 'type': 'app', 'state': 'running'},
            {'id': PROJECT, 'type': 'sftp', 'state': 'exited', 'publicKey': 'ssh-ed25519 YWJj test'},
        ])

    @unittest.skipUnless(shutil.which('mkfs.ext4') and shutil.which('debugfs'), 'ext4 tools not installed')
    def test_sparse_archive_roundtrip_preserves_ext4_content_and_file_mode(self):
        base = self.images.parent
        source = base / 'project-files'
        source.mkdir()
        file = source / 'index.html'
        file.write_text('project migration roundtrip')
        file.chmod(0o640)
        image = self.images / (PROJECT + '.img')
        archive = self.snapshot / 'project-images.tar.gz'
        subprocess.run(['mkfs.ext4', '-q', '-F', '-d', str(source), str(image)], check=True)
        subprocess.run(['tar', '--sparse', '-czf', str(archive), '-C', str(base), 'images'], check=True)
        self.checksum()
        migration.verify(self.snapshot)
        restored = base / 'restored'
        restored.mkdir()
        subprocess.run(['tar', '--extract', '--gzip', '--sparse', '--file', str(archive), '--directory', str(restored)], check=True)
        restored_image = restored / 'images' / image.name
        self.assertEqual(restored_image.stat().st_size, 64 * migration.MIB)
        self.assertEqual(migration.digest(restored_image), migration.digest(image))
        content = subprocess.run(['debugfs', '-R', 'cat /index.html', str(restored_image)], capture_output=True, check=True, text=True)
        self.assertEqual(content.stdout, 'project migration roundtrip')
        metadata = subprocess.run(['debugfs', '-R', 'stat /index.html', str(restored_image)], capture_output=True, check=True, text=True)
        self.assertRegex(metadata.stdout, r'Mode:\s+0640')

    def test_changed_secret_file_invalidates_the_snapshot(self):
        (self.snapshot / '.env').write_text('TEST_ENVIRONMENT=changed\n')
        with self.assertRaisesRegex(ValueError, 'Checksum failed'):
            migration.verify(self.snapshot)

    def test_capacity_includes_retired_images_and_preserves_host_reserve(self):
        archived = self.images.parent / 'archived'
        archived.mkdir()
        with (archived / (PROJECT + '.img')).open('wb') as stream:
            stream.truncate(128 * migration.MIB)
        subprocess.run(['tar', '--sparse', '-czf', str(self.snapshot / 'archived.tar.gz'),
                        '-C', str(archived.parent), 'archived'], check=True)
        self.checksum()
        migration.verify(self.snapshot)
        required = (64 + 128) * migration.MIB + migration.RESTORE_RESERVE
        usage = SimpleNamespace(free=required - 1)
        with patch.object(migration.shutil, 'disk_usage', return_value=usage):
            with self.assertRaisesRegex(ValueError, 'active and archived images'):
                migration.check_restore_capacity(self.snapshot, self.images.parent)
        usage = SimpleNamespace(free=required)
        with patch.object(migration.shutil, 'disk_usage', return_value=usage):
            migration.check_restore_capacity(self.snapshot, self.images.parent)

    def test_owner_archive_marker_has_a_bounded_exact_json_schema(self):
        archived = self.images.parent / 'archived'
        archived.mkdir()
        marker = archived / (PROJECT + '.retired')
        marker.write_text(json.dumps({'owner': PROJECT, 'bytes': 64 * migration.MIB}))
        subprocess.run(['tar', '-czf', str(self.snapshot / 'archived.tar.gz'),
                        '-C', str(archived.parent), 'archived'], check=True)
        self.checksum()
        migration.verify(self.snapshot)
        marker.write_text(json.dumps({'owner': PROJECT, 'bytes': 64 * migration.MIB, 'extra': True}))
        subprocess.run(['tar', '-czf', str(self.snapshot / 'archived.tar.gz'),
                        '-C', str(archived.parent), 'archived'], check=True)
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Unexpected member name or size'):
            migration.verify(self.snapshot)

    def test_oversized_owner_archive_marker_is_rejected(self):
        archived = self.images.parent / 'archived'
        archived.mkdir()
        (archived / (PROJECT + '.retired')).write_bytes(b'{' + b' ' * 600 + b'}')
        subprocess.run(['tar', '-czf', str(self.snapshot / 'archived.tar.gz'),
                        '-C', str(archived.parent), 'archived'], check=True)
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Unexpected member name or size'):
            migration.verify(self.snapshot)

    def test_backup_writer_preserves_the_disk_reserve_between_chunks(self):
        target = self.images.parent / 'bounded-output.gz'
        first = b'a' * migration.MIB
        data = first + b'b'
        usage = [SimpleNamespace(free=migration.RESTORE_RESERVE + migration.MIB),
                 SimpleNamespace(free=migration.RESTORE_RESERVE)]
        with patch.object(migration.shutil, 'disk_usage', side_effect=usage):
            with self.assertRaisesRegex(ValueError, 'preserve the host disk reserve'):
                migration.write_backup_artifact(target, io.BytesIO(data))
        self.assertEqual(target.read_bytes(), first)
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)

    def test_backup_writer_rejects_existing_output_and_writes_complete_data(self):
        target = self.images.parent / 'bounded-output.gz'
        data = b'complete backup artifact'
        with patch.object(migration.shutil, 'disk_usage', return_value=SimpleNamespace(free=migration.RESTORE_RESERVE + len(data))):
            migration.write_backup_artifact(target, io.BytesIO(data))
        self.assertEqual(target.read_bytes(), data)
        with self.assertRaises(FileExistsError):
            migration.write_backup_artifact(target, io.BytesIO(b'replacement'))
        self.assertEqual(target.read_bytes(), data)

    def test_runtime_state_cannot_inject_docker_targets(self):
        (self.snapshot / 'runtime-state.txt').write_text('--privileged running\n')
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Unknown platform runtime name'):
            migration.verify(self.snapshot)

    def test_runtime_is_rejected_if_its_sftp_volume_is_missing(self):
        self.volume.unlink()
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Missing SFTP volume'):
            migration.verify(self.snapshot)

    def test_existing_sftp_host_keys_cannot_be_silently_regenerated(self):
        (self.keys / 'ssh_host_ed25519_key').unlink()
        subprocess.run(['tar', '-czf', str(self.volume), '-C', str(self.keys), '.'], check=True)
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Existing SFTP host keys'):
            migration.verify(self.snapshot)

    def test_mismatched_host_pair_fails_even_with_valid_manifest(self):
        other = self.keys.parent / 'other'
        subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', other], check=True)
        shutil.copyfile(other.with_suffix('.pub'), self.keys / 'ssh_host_ed25519_key.pub')
        subprocess.run(['tar', '-czf', self.volume, '-C', self.keys, '.'], check=True)
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'mismatched SFTP'):
            migration.verify(self.snapshot)

        # A detached key volume may survive the container.
        (self.snapshot / 'runtime-state.txt').write_text(f'zh-p-{PROJECT} running\n')
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'mismatched SFTP'):
            migration.verify(self.snapshot)

    def test_created_sftp_allows_no_host_pair_but_rejects_partial_pair(self):
        state = self.snapshot / 'runtime-state.txt'
        state.write_text(state.read_text().replace(' exited', ' created'))
        (self.keys / 'ssh_host_ed25519_key').unlink()
        subprocess.run(['tar', '-czf', self.volume, '-C', self.keys, '.'], check=True)
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Existing SFTP host keys'):
            migration.verify(self.snapshot)
        (self.keys / 'ssh_host_ed25519_key.pub').unlink()
        subprocess.run(['tar', '-czf', self.volume, '-C', self.keys, '.'], check=True)
        self.checksum()
        migration.verify(self.snapshot)

    def test_sftp_mounts_require_the_actual_project_key_volume(self):
        mounts = [
            {'Type': 'volume', 'Name': 'zh-sshkeys-' + PROJECT, 'Destination': '/keys'},
            {'Type': 'bind', 'Source': '/opt/zawertun-host/data/projects/' + PROJECT, 'Destination': '/srv/files', 'RW': True},
        ]
        migration.check_sftp_mounts(PROJECT, mounts)
        mounts[0]['Name'] = 'undefined'
        with self.assertRaisesRegex(ValueError, 'unexpected host-key storage'):
            migration.check_sftp_mounts(PROJECT, mounts)

    def test_sftp_mounts_reject_another_project_image(self):
        mounts = [
            {'Type': 'volume', 'Name': 'zh-sshkeys-' + PROJECT, 'Destination': '/keys'},
            {'Type': 'bind', 'Source': '/opt/zawertun-host/data/projects/foreign', 'Destination': '/srv/files', 'RW': True},
        ]
        with self.assertRaisesRegex(ValueError, 'does not match its saved project'):
            migration.check_sftp_mounts(PROJECT, mounts)

    def test_empty_sftp_keys_block_migration(self):
        (self.keys / 'ssh_host_ed25519_key').write_bytes(b'')
        subprocess.run(['tar', '-czf', str(self.volume), '-C', str(self.keys), '.'], check=True)
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Unexpected member name or size'):
            migration.verify(self.snapshot)

    def test_symlink_in_key_archive_is_rejected_even_with_matching_hash(self):
        (self.keys / 'ssh_host_ed25519_key').unlink()
        (self.keys / 'ssh_host_ed25519_key').symlink_to('/etc/passwd')
        subprocess.run(['tar', '-czf', str(self.volume), '-C', str(self.keys), '.'], check=True)
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'Unexpected member type'):
            migration.verify(self.snapshot)

    def test_project_uuid_and_allocation_must_match_image_inventory(self):
        (self.snapshot / 'project-state.json').write_text(json.dumps([
            {'id': PROJECT, 'storage_mb': 128, 'execution_mode': 'docker', 'status': 'running'},
        ]))
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'image missing or different size'):
            migration.verify(self.snapshot)

    def test_transient_project_operations_block_migration(self):
        (self.snapshot / 'project-state.json').write_text(json.dumps([
            {'id': PROJECT, 'storage_mb': 64, 'execution_mode': 'docker', 'status': 'deleting'},
        ]))
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'pending project lifecycle'):
            migration.verify(self.snapshot)

    def test_external_secret_survives_roundtrip_and_existing_different_secret_is_preserved(self):
        source = self.images.parent / 'source'
        directory = source / 'data' / 'platform-secrets'
        directory.mkdir(parents=True)
        secret = directory / migration.SECRET_FILE
        content = b'local-fixture-application-secret'
        secret.write_bytes(content)
        secret.chmod(0o600)
        (self.snapshot / '.env').write_text('MICROSOFT_CLIENT_SECRET_FILE=' + migration.SECRET_CONTAINER_PATH + '\n')
        migration.capture_secrets(self.snapshot, source)
        self.checksum()
        migration.verify(self.snapshot)
        destination = self.images.parent / 'restored'
        migration.restore_secrets(self.snapshot, destination)
        restored = destination / 'data' / 'platform-secrets' / migration.SECRET_FILE
        self.assertEqual(restored.read_bytes(), content)
        self.assertEqual(restored.stat().st_mode & 0o777, 0o600)
        migration.restore_secrets(self.snapshot, destination)
        restored.write_text('different-existing-private-secret')
        with self.assertRaisesRegex(ValueError, 'Existing Microsoft secret'):
            migration.restore_secrets(self.snapshot, destination)
        self.assertEqual(restored.read_text(), 'different-existing-private-secret')

    def test_external_secret_cannot_be_silently_omitted(self):
        (self.snapshot / '.env').write_text('MICROSOFT_CLIENT_SECRET_FILE=' + migration.SECRET_CONTAINER_PATH + '\n')
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'secret is missing'):
            migration.verify(self.snapshot)

    def test_noncanonical_secret_path_requires_migration_preparation(self):
        (self.snapshot / '.env').write_text('MICROSOFT_CLIENT_SECRET_FILE=/etc/another-secret\n')
        self.checksum()
        with self.assertRaisesRegex(ValueError, 'canonical'):
            migration.verify(self.snapshot)

    def test_operator_settings_are_restored_inactive_with_private_permissions(self):
        source = self.images.parent / 'source'
        source.mkdir()
        system = self.images.parent / 'system'
        (system / 'etc' / 'zawertun').mkdir(parents=True)
        (system / 'etc' / 'cloudflared').mkdir()
        (source / '.env.cloudflared').write_text('TUNNEL_TOKEN=synthetic-fixture-token\n')
        (system / 'etc' / 'zawertun' / 'backup.env').write_text(
            'RESTIC_REPOSITORY=synthetic-fixture-repo\nRESTIC_PASSWORD_FILE=/etc/zawertun/restic-password\n')
        restic_password = system / 'etc' / 'zawertun' / 'restic-password'
        restic_password.write_text('synthetic-fixture-restic-password')
        credentials = system / 'etc' / 'cloudflared' / (PROJECT + '.json')
        credentials.write_text('{"fixture":"private-connector-credentials"}')
        config = system / 'etc' / 'cloudflared' / 'config.yml'
        config.write_text('credentials-file: /etc/cloudflared/' + credentials.name + '\n')
        migration.capture_operator_config(self.snapshot, source, system)
        self.checksum()
        migration.verify(self.snapshot)
        target = self.images.parent / 'destination'
        migration.restore_operator_config(self.snapshot, target)
        inactive = target / 'backups' / 'restored-settings'
        self.assertEqual((inactive / 'cloudflared' / 'config.yml').read_text(), config.read_text())
        self.assertEqual((inactive / 'cloudflared' / credentials.name).read_text(), credentials.read_text())
        self.assertEqual((inactive / 'zawertun' / 'restic-password').read_text(), restic_password.read_text())
        self.assertEqual((inactive / 'zawertun' / 'cloudflared.env').stat().st_mode & 0o777, 0o600)
        self.assertFalse((target / '.env.cloudflared').exists())
        self.assertFalse((target / 'etc').exists())

    def test_operator_configuration_cannot_follow_a_symlink(self):
        source = self.images.parent / 'source'
        source.mkdir()
        system = self.images.parent / 'system'
        (source / '.env.cloudflared').symlink_to(self.snapshot / '.env')
        with self.assertRaisesRegex(ValueError, 'bounded regular files'):
            migration.capture_operator_config(self.snapshot, source, system)

    def test_missing_referenced_cloudflare_credential_blocks_export(self):
        source = self.images.parent / 'source'
        source.mkdir()
        system = self.images.parent / 'system'
        (system / 'etc' / 'cloudflared').mkdir(parents=True)
        (system / 'etc' / 'cloudflared' / 'config.yml').write_text('credentials-file: /root/private.json\n')
        with self.assertRaises(FileNotFoundError):
            migration.capture_operator_config(self.snapshot, source, system)

    def test_referenced_cloudflare_credential_outside_default_directory_is_captured_passively(self):
        source = self.images.parent / 'source'
        source.mkdir()
        system = self.images.parent / 'system'
        (system / 'etc' / 'cloudflared').mkdir(parents=True)
        (system / 'root').mkdir()
        (system / 'root' / 'connector.json').write_text('{"fixture":"external-credential"}')
        (system / 'etc' / 'cloudflared' / 'config.yml').write_text('credentials-file: /root/connector.json\n')
        migration.capture_operator_config(self.snapshot, source, system)
        self.checksum()
        migration.verify(self.snapshot)
        target = self.images.parent / 'destination'
        migration.restore_operator_config(self.snapshot, target)
        restored = target / 'backups' / 'restored-settings' / 'cloudflared' / 'credentials.json'
        self.assertEqual(restored.read_text(), '{"fixture":"external-credential"}')
        self.assertFalse((target / 'root').exists())
