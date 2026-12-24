"""One disposable, two-project account in the native PHP and SFTP CI job."""
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import stat
import subprocess
import sys
import threading
import time

from shared_account_pool import require_lab, command, digest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from account_quota_journal import private_file
from migrate_shared_account import require_offline, PoolRecoveryRequired
import quota_abort
import quota_activate
import quota_candidate
import quota_close
import quota_config_activation as activation
import quota_config_snapshot
import quota_images
import quota_inputs
import quota_preflight
import quota_prepare
import quota_runtime as runtime
import storage
from quota_config_plan import plan_quota_config, _POLICY
from shared_account_storage import SharedAccountStorage, identity, MIB

HOME = Path('/opt/zawertun-host')
BASE = HOME / 'data'
SETTINGS = b'STORAGE_MODE=account\nUSER_STORAGE_MB=1200\nMAX_PROJECTS=2\nPLATFORM_STORAGE_MB=122880\n'


def fixture():
    require_lab()
    if not __debug__ or os.environ.get('ZAWERTUN_DISPOSABLE_DOCKER_TESTS') != '1':
        raise PermissionError('Missing Docker test opt-in')
    token, owner, php, site = (identity(os.environ[name]) for name in
                               ('ZH_NATIVE_TOKEN', 'ZH_NATIVE_OWNER', 'ZH_NATIVE_PROJECT', 'ZH_STATIC_PROJECT'))
    assert len({token, owner, php, site}) == 4
    return token, owner, php, site


def write(path, data):
    with path.open('xb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def setup():
    token, owner, php, site = fixture()
    # Do not adopt any existing tree. Hosted /opt may be runner-writable.
    assert not os.path.lexists(HOME) and not os.path.lexists('/run/zawertun-backup.lock')
    opt = HOME.parent
    assert stat.S_ISDIR(opt.lstat().st_mode) and not opt.is_symlink()
    os.chown(opt, 0, 0)
    opt.chmod(0o755)
    HOME.mkdir(mode=0o755)
    BASE.mkdir(mode=0o755)
    write(BASE / ('.native-sftp-' + php), (token + ':' + php).encode())
    write(Path('/run/zawertun-backup.lock'), b'')
    write(BASE / '.storage-service.lock', b'')
    write(HOME / 'settings', SETTINGS)
    write(HOME / 'policy', SETTINGS)
    engine = SharedAccountStorage(BASE, max_quota_mib=1200, max_projects=2, global_limit_mib=122880)
    generation = engine.allocate_account(owner, 1200)
    for project, uid in ((php, 1000), (site, 23001)):
        engine.attach_project(owner, project, uid, generation=generation)
    page = BASE / 'projects' / site / 'index.html'
    write(page, site.encode())
    os.chown(page, 23001, 23001)
    assert engine.usage(owner)['projects'] == 2


def detach():
    token, owner, php, site = fixture()
    marker = BASE / ('.native-sftp-' + php)
    private_file(marker.lstat())
    assert marker.read_text() == token + ':' + php
    engine = SharedAccountStorage(BASE, max_quota_mib=1200, max_projects=2)
    with engine.locked():
        data = engine.read(owner)
        assert set(data['projects']) == {php, site}
        pool = engine.verify_pool(data)
        for project, uid in ((php, 1000), (site, 23001)):
            engine.verify_binding(pool / project, BASE / 'projects' / project, uid)
        for project in (php, site):
            command('umount', str(BASE / 'projects' / project))
        command('umount', str(pool))
    # Preserve the original and the replacement on the disposable runner.


def stop_for_cutover(*containers):
    # docker stop may finish before systemd has retired the container scope.
    # Only wait before entering the migration, never replay a publication.
    runtime.docker('stop', *containers)
    for attempt in range(41):
        try:
            require_offline()
            return
        except PoolRecoveryRequired as error:
            if str(error) != 'Active Docker scopes remain' or attempt == 40:
                raise
            time.sleep(0.25)


def start_database(pg):
    runtime.docker('start', pg)
    for _ in range(60):
        try:
            runtime.docker('exec', pg, 'pg_isready', '-U', 'zawertun', '-d', 'zawertun')
            return
        except subprocess.CalledProcessError:
            time.sleep(0.5)
    raise RuntimeError('Fixture PostgreSQL unavailable')


def sql(action, source, *extra):
    # Use the same CLI and Unix socket protocol as the offline kit. Run as
    # the hosted runner without access to the private migration directory.
    socket = Path(os.environ['ZH_NATIVE_DIRECTORY']) / 'pg-socket'
    assert socket.parent.parent == Path('/tmp') and socket.parent.name.startswith('zh-native-sftp-')
    assert (socket / '.s.PGSQL.5432').is_socket()
    return subprocess.run(['runuser', '-u', 'runner', '--', 'env', 'PGHOST=' + str(socket),
                           'PGDATABASE=zawertun', 'PGUSER=zawertun', os.environ['LAB_NODE'],
                           '--import', 'tsx', 'src/quotaMaintenance.ts', action,
                           hashlib.sha256(source).hexdigest(), *extra],
                          cwd=Path(__file__).resolve().parents[1] / 'apps/backend',
                          input=source, capture_output=True, check=True, timeout=30).stdout


@contextmanager
def cutover(batch, evidence, pg, broker, direction):
    assert direction in ('abort', 'apply')
    _, owner, php, site = fixture()
    assert pg == os.environ['ZH_NATIVE_POSTGRES_ID'] and broker == os.environ['ZH_NATIVE_BROKER_ID']
    assert runtime.observe(True)[1] == set()
    original = digest(BASE / 'projects' / php / 'native-fixture.bin')
    stop_for_cutover(broker, pg)
    assert not runtime.docker('ps', '-q').strip()
    detach()
    activation.ENV_PATH, activation.POLICY_PATH = HOME / 'settings', HOME / 'policy'
    quota_candidate.STAGING = evidence
    plan = plan_quota_config(SETTINGS, SETTINGS)
    snapshot = quota_config_snapshot.capture(evidence, batch, activation.ENV_PATH, activation.POLICY_PATH,
                                             plan.old_env_sha256, plan.old_policy_sha256)
    args = batch, evidence, snapshot
    write(evidence / 'absence.json', b'{}')
    prepared = quota_prepare.prepare(*args)
    assert prepared['verified'] == 1 and prepared['fenced']
    inputs = quota_inputs.export(*args, 'zawertun', 'verified')
    assert inputs == digest(evidence / 'inputs.json')
    start_database(pg)
    document = sql('prepare', (evidence / 'inputs.json').read_bytes())
    write(evidence / 'plan.json', document)
    stop_for_cutover(pg)
    moved = quota_images.run('publish', *args, prepared['journal_sha256'], inputs)
    assert moved['moved'] == 1 and moved['fenced']
    assert quota_inputs.export(*args, 'zawertun', 'published') == inputs
    start_database(pg)
    proofs = ()
    release = batch, direction, evidence, snapshot
    if direction == 'abort':
        # The replacement is already in place. Prove that SQL is still at
        # the source revision before putting back the original filesystem.
        write(evidence / 'sql-source.sha256', sql('verify-source', document))
        stop_for_cutover(pg)
        proofs = prepared['journal_sha256'], inputs, digest(evidence / 'plan.json')
        assert quota_abort.run('check', *args, *proofs)['remaining'] == 1
        assert quota_abort.run('restore', *args, *proofs)['restored'] == 1
        assert quota_abort.run('close', *args, *proofs)['fenced'] is False
        assert activation.ENV_PATH.read_bytes() == activation.POLICY_PATH.read_bytes() == SETTINGS
        quota = 1200
    else:
        result = sql('apply', document)
        write(evidence / 'db-summary.json', result)
        summary = digest(evidence / 'db-summary.json')
        write(evidence / 'sql-apply.sha256', sql('verify-apply', document, summary))
        stop_for_cutover(pg)
        quota_activate.run('apply', *args, digest(evidence / 'plan.json'), summary)
        assert quota_close.run('capture', *release) == 'captured_fenced'
        assert quota_close.run('commit', *release) == 'archived'
        quota = 512

    def verify(**kwargs):
        if direction == 'abort':
            assert quota_abort.run('verify-broker', *args, *proofs, **kwargs)['broker_verified']
        else:
            assert quota_close.run('verify-broker', *release, **kwargs) == 'broker_verified'

    os.environ.update(_POLICY.parse_policy(activation.POLICY_PATH.read_text()))
    # Emulate fresh service startup in this process, including the old
    # 120 GiB platform budget after a cancelled migration.
    storage.ACTIVE_LIMIT = storage.disk_policy(os.environ)['PLATFORM_STORAGE_MB'] * MIB
    assert storage.SHARED_ENGINE is None
    lock = storage.acquire_service_lock()
    try:
        engine = storage.account_engine()
        storage.SHARED_BINDINGS = engine.restore_accounts()
        assert storage.SHARED_BINDINGS == {php: owner, site: owner}
        assert engine.usage(owner)['quota_bytes'] == quota * MIB
        assert (BASE / 'projects' / site / 'index.html').read_text() == site
        assert digest(BASE / 'projects' / php / 'native-fixture.bin') == original
        if direction == 'apply':
            assert quota_close.run('verify-boot', *release) == 'mounts_verified'
        quota_preflight.SOCKET = str(evidence / 'storage.sock')
        with storage.BoundedStorageServer(quota_preflight.SOCKET, storage.StorageHandler) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                verify()
                try:
                    verify(required_bindings={php: (owner, 23001)})
                except ValueError as exc:
                    assert 'Runtime storage binding mismatch' in str(exc)
                else:
                    raise AssertionError('PHP accepted the sibling site UID')
                start_database(pg)
                count = runtime.docker('exec', pg, 'psql', '-XAtq', '-U', 'zawertun', '-d', 'zawertun',
                                       '-c', f'SELECT count(*) FROM projects WHERE storage_mb={quota}')
                assert count.strip() == b'2'
                runtime.docker('start', broker)
                for _ in range(60):
                    try:
                        if not runtime.observe(True)[1]:
                            break
                    except subprocess.CalledProcessError:
                        time.sleep(0.5)
                else:
                    raise RuntimeError('Fixture runtime unavailable')
                yield snapshot, proofs
            finally:
                server.shutdown()
                worker.join()
    finally:
        os.close(lock)


if __name__ == '__main__':
    {'setup': setup, 'detach': detach}[sys.argv[1]]()
