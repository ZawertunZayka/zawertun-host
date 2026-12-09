#!/usr/bin/env python3
"""Disposable root CI roundtrip of shared-account backup and mount reconstruction.

This is not a full PostgreSQL/MariaDB/runtime disaster-recovery test. No existing
platform path is touched; the caller must explicitly opt in to a hosted runner.
"""
import importlib.util
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tests'))
from shared_account_pool import require_lab, command, digest, write_project


def main():
    require_lab()
    sys.path.insert(0, str(ROOT / 'scripts'))
    from shared_account_storage import SharedAccountStorage
    spec = importlib.util.spec_from_file_location('backup_verify_lab', ROOT / 'scripts/migration-verify.py')
    verify = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(verify)
    os.umask(0o077)
    root = pathlib.Path(tempfile.mkdtemp(prefix='zh-shared-backup-lab-'))
    try:
        installation = root / 'source'
        data = installation / 'data'
        data.mkdir(parents=True, mode=0o700)
        (data / 'images').mkdir(mode=0o700)
        (installation / '.env').write_text('STORAGE_MODE=account\nUSER_STORAGE_MB=64\nMAX_PROJECTS=5\n')
        engine = SharedAccountStorage(data, global_limit_mib=1300, free_reserve_mib=1)
        owner = str(uuid.uuid4())
        projects = [str(uuid.uuid4()) for _ in range(3)]
        generation = engine.allocate_account(owner, 64)
        for index, project in enumerate(projects):
            engine.attach_project(owner, project, 23010 + index, generation=generation)
            write_project(data / 'projects' / project, 23010 + index, 1 + index)
        engine.remove_project(owner, projects[2], archive=True)
        retired = data / 'account-archives' / (projects[2] + '.img')
        retired_hash = digest(retired)
        original = {p: digest(data / 'projects' / p / 'payload') for p in projects[:2]}
        snapshot = root / 'snapshot'
        snapshot.mkdir(mode=0o700)
        shutil.copyfile(installation / '.env', snapshot / '.env')
        (snapshot / '.env').chmod(0o600)
        (snapshot / 'docker-compose.yml').write_text('services: {}\n')
        (snapshot / 'runtime-state.txt').write_text('')
        (snapshot / 'active-services.txt').write_text('')
        (snapshot / 'project-state.json').write_text(json.dumps([
            {'id': project, 'owner_id': owner, 'storage_mb': 64, 'execution_mode': 'static', 'status': 'running'}
            for project in projects[:2]]))
        import gzip
        for name in ('postgres.sql.gz', 'mariadb.sql.gz'):
            (snapshot / name).write_bytes(gzip.compress(b'-- Filesystem roundtrip fixture only\n'))
        subprocess.run(['tar', '--sparse', '--numeric-owner', '-czf', str(snapshot / 'project-images.tar.gz'),
                        '-C', str(data), 'images'], check=True, timeout=30)
        verify.capture_account_storage(snapshot, installation)
        verify.check_content(snapshot)
        (snapshot / 'SHA256SUMS').write_text(''.join(
            f'{verify.digest(snapshot / name)}  ./{name}\n' for name in sorted(verify.inventory(snapshot))))
        (snapshot / '.complete').touch()
        verify.verify(snapshot)
        for project in projects[:2]:
            command('umount', str(data / 'projects' / project))
        command('umount', str(engine.pool(owner)))
        restored = root / 'restored'
        restored.mkdir(mode=0o700)
        subprocess.run(['tar', '--extract', '--gzip', '--sparse', '--no-same-owner', '--no-same-permissions',
                        '--file', str(snapshot / 'account-storage.tar.gz'), '--directory', str(restored)],
                       check=True, timeout=30)
        recovery = SharedAccountStorage(restored, global_limit_mib=1300, free_reserve_mib=1)
        recovery.restore_accounts()
        metadata = recovery.read(owner)
        if metadata['generation'] != generation or set(metadata['projects']) != set(projects[:2]):
            raise RuntimeError('Restored account identities differ from the backup')
        for index, project in enumerate(projects[:2]):
            payload = restored / 'projects' / project / 'payload'
            if digest(payload) != original[project] or payload.stat().st_uid != 23010 + index:
                raise RuntimeError('Restored project content or ownership differs')
        if (restored / 'projects' / projects[0]).stat().st_dev != (restored / 'projects' / projects[1]).stat().st_dev:
            raise RuntimeError('Shared project quota was split during restore')
        if digest(restored / 'account-archives' / retired.name) != retired_hash:
            raise RuntimeError('Private retired account snapshot differs')
        manifest = verify.runtime_manifest(snapshot, restored / 'account-images')
        if manifest['storageMode'] != 'account' or len(manifest['images']) != 2 or manifest['containers']:
            raise RuntimeError('Shared runtime restore manifest is inconsistent')
        write_project(restored / 'projects' / projects[1], 23011, 1)
        print('shared_backup_roundtrip=true identities_preserved=true private_archive_preserved=true shared_quota_preserved=true full_stack_restore=false')
    finally:
        failed = False
        mounts = [line.split()[4] for line in pathlib.Path('/proc/self/mountinfo').read_text().splitlines()
                  if line.split()[4].startswith(str(root) + '/')]
        for mount in sorted(mounts, key=lambda path: (0 if '/projects/' in path else 1, -path.count('/'))):
            try:
                command('umount', mount)
            except Exception:
                failed = True
        if failed:
            raise RuntimeError('Lab mounts retained; refusing recursive cleanup')
        shutil.rmtree(root)


if __name__ == '__main__':
    main()
