#!/usr/bin/env python3
"""Hosted-only publication crash fixture; no platform image or service changes."""
import json
import os
import pathlib
import stat
import tempfile
import pwd
import subprocess
import sys
import uuid
from shared_account_pool import require_lab, command, digest
from account_pool_shrink_lab import clone, verify_projects
from account_quota_journal import BatchJournal
from account_quota_publication import Publication


def boot_copy(home, active, metadata, records, environment, quota):
    """Boot only a separate copy. Never remove the source batch fence."""
    require_lab()
    from shared_account_storage import SharedAccountStorage
    base = home / ('boot-' + str(quota))
    base.mkdir(mode=0o700)
    owner = metadata.stem
    engine = SharedAccountStorage(base, max_quota_mib=quota)
    with engine.locked():
        clone(active, engine.image(owner))
        clone(metadata, engine.metadata_path(owner))
    verify_boot(engine, owner, records, environment, quota, synthetic_marker=True)
    assert (home / 'data' / '.account-migration.pending').is_file()
    print(f'quota_boot_mib={quota} interrupted_bind_recovered=true cold_remount=true')


def verify_boot(engine, owner, records, environment, quota, *, synthetic_marker=False, check_mounts=None):
    require_lab()
    base = engine.base
    child = """
import os,sys
import storage
from shared_account_storage import SharedAccountStorage
from pathlib import Path
storage.BASE=Path(sys.argv[1])
lock=storage.acquire_service_lock()
if storage.migration_pending():
    sys.exit(24)
engine=SharedAccountStorage(storage.BASE, max_quota_mib=int(sys.argv[2]))
if sys.argv[3]=='interrupt':
    verify=engine.verify_binding
    def interrupt(*args):
        verify(*args)
        os._exit(23)
    engine.verify_binding=interrupt
bindings=engine.restore_accounts()
if bindings!=engine.ready_bindings() or not bindings:
    raise RuntimeError('Recovered routing map mismatch')
for project, owner in bindings.items():
    engine.resolve_project(owner, project)
"""
    def boot(mode, status):
        result = subprocess.run([sys.executable, '-c', child, str(base), str(quota), mode],
                                env=environment, timeout=90)
        if result.returncode != status:
            raise RuntimeError('Unexpected interrupted boot result')

    marker = base / '.account-migration.pending'
    if synthetic_marker:
        marker.write_bytes(b'isolated-boot-test')
        boot('fenced', 24)
        assert not os.path.ismount(engine.pool(owner))
        marker.unlink()  # synthetic marker on the isolated copy, never the source
    else:
        assert not marker.exists()
    targets = [base / 'projects' / key for key in records]
    try:
        boot('interrupt', 23)
        assert sum(os.path.ismount(path) for path in targets) == 1
        boot('resume', 0)
        verify_projects(base / 'projects', records)
        assert engine.usage(owner)['quota_bytes'] == quota * 1024**2
        assert engine.ready_bindings() == {project: owner for project in records}
        for target in targets:
            command('umount', str(target))
        command('umount', str(engine.pool(owner)))
        boot('cold', 0)
        if check_mounts:
            check_mounts()
        verify_projects(base / 'projects', records)
    finally:
        for target in [*targets, engine.pool(owner)]:
            if os.path.ismount(target):
                command('umount', str(target))
    if subprocess.check_output(['losetup', '-j', str(engine.image(owner))], timeout=10).strip():
        raise RuntimeError('Test copy remains attached')


def run_publication_trial(root, source, staged, records, *, interrupted=False, cancel=False):
    require_lab()
    home = root / 'publication'
    home.mkdir(mode=0o700)
    base = home / 'data'
    base.mkdir(mode=0o700)
    images, meta = base / 'account-images', base / 'account-meta'
    images.mkdir(mode=0o700)
    meta.mkdir(mode=0o700)
    for lock in (base / '.storage-service.lock', meta / '.writer.lock'):
        lock.write_bytes(b'')
        lock.chmod(0o600)
    # The real global guard is used on the disposable runner. Never replace or
    # chmod an existing lock. Keep the empty coordination file after this trial;
    # unlinking a lock path could defeat another process's acquired lock.
    lock_path = '/run/zawertun-backup.lock'
    try:
        descriptor = os.open(lock_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    except FileExistsError:
        descriptor = os.open(lock_path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600:
            raise RuntimeError('Unsafe disposable backup lock')
    finally:
        os.close(descriptor)
    owner, transaction, old_generation, new_generation = (str(uuid.uuid4()) for _ in range(4))
    active = images / (owner + '.img')
    candidate = images / ('.quota-' + transaction + '.img')
    retained = images / ('.quota-old-' + transaction + '.img')
    clone(source, active)
    clone(staged, candidate)
    metadata = meta / (owner + '.json')
    original_manifest = {'owner': owner, 'generation': old_generation, 'quota_mib': 1200, 'state': 'ready',
                         'projects': {name: {'uid': value['attributes'][0], 'state': 'ready'} for name, value in records.items()}}
    old_raw = json.dumps(original_manifest, separators=(',', ':')).encode()
    with metadata.open('xb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(old_raw)
        stream.flush()
        os.fsync(stream.fileno())
    descriptor = os.open(meta, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    original_hash, candidate_hash = digest(active), digest(candidate)
    intent = {'format': 'account-quota-copy-v1', 'transaction': transaction, 'owner': owner,
              'old_generation': old_generation, 'new_generation': new_generation,
              'source_mib': 1200, 'target_mib': 512, 'source_sha256': original_hash,
              'source_manifest_sha256': digest(metadata), 'candidate_sha256': None,
              'phase': 'copying', 'aborted': False}
    batch = (str(uuid.uuid4()), owner)
    with BatchJournal(base, *batch) as journal:
        journal.begin_batch([intent])
        journal.transition(transaction, 'copying', old_generation, 'verified', candidate_sha256=candidate_hash)
    environment = {**os.environ, 'LAB_BATCH': batch[0], 'LAB_OWNER': owner, 'PYTHONPATH': str(pathlib.Path(__file__).resolve().parents[1] / 'scripts')}
    prepare_config_trial(home, batch, environment)
    batch_call = '''import pathlib,quota_images
home=pathlib.Path(sys.argv[1]).parent
quota_images.activation.ENV_PATH=home/'.env'
quota_images.activation.POLICY_PATH=home/'policy'
quota_images.run('publish',os.environ['LAB_BATCH'],home/'private',os.environ['LAB_SNAPSHOT'],
                 os.environ['LAB_VERIFIED'],os.environ['LAB_INPUTS'])
'''
    def journal_crash(action):
        child = """import os,sys,signal
from account_quota_journal import PENDING,TEMPORARY
real=os.replace
def interrupt(src,dst,**kwargs):
 if src==TEMPORARY and dst==PENDING:
  os.kill(os.getpid(),signal.SIGKILL)
 return real(src,dst,**kwargs)
os.replace=interrupt
"""
        operation = batch_call.replace("run('publish'", f"run('{action}'")
        result = subprocess.run([sys.executable, '-c', child + operation, str(base)],
                                env=environment, capture_output=True, timeout=120)
        if result.returncode != -9:
            raise RuntimeError('Expected SIGKILL before the durable journal rename')
        staged = base / '.account-quota.next'
        pending = base / '.account-migration.pending'
        expected = staged.read_bytes()
        assert pending.read_bytes() != expected
        recover = batch_call.replace("run('publish'", f"run('recover-journal-{action}'")
        subprocess.run([sys.executable, '-c', 'import os,sys\n' + recover, str(base)],
                       env=environment, capture_output=True, check=True, timeout=120)
        assert not staged.exists() and pending.read_bytes() == expected
        print(f'journal_{action}_sigkill_resume=true still_fenced=true')

    journal_crash('publish')
    rename_child = '''import os,sys
import account_quota_publication as publication
real=publication.rename_noreplace
def abrupt(*args):
 real(*args)
 os._exit(23)
publication.rename_noreplace=abrupt
''' + batch_call
    # Each child dies after the next image rename. It cannot run __exit__;
    # kernel lock release and fresh-process recovery are tested independently.
    for expected in ('old_retained', 'candidate_active'):
        result = subprocess.run([sys.executable, '-c', rename_child, str(base)], env=environment,
                                capture_output=True, timeout=120)
        if result.returncode != 23:
            raise RuntimeError('Publication rename crash fixture failed')
        with Publication(base, batch=batch) as publisher:
            view = publisher.inspect()
            assert view['state'] == expected and view['record']['phase'] == 'publishing'
        assert digest(retained) == original_hash
        assert (base / '.account-migration.pending').is_file()
        if cancel:
            # The first rename left no active image, before any SQL mutation.
            private = home / 'private'
            inputs = (private / 'inputs.json').read_text()
            with tempfile.TemporaryDirectory(prefix='zh-quota-', dir='/tmp') as cluster:
                state = json.loads(sql_phase(cluster, 'abort', {
                    'inputs': inputs, 'checksum': environment['LAB_INPUTS'], 'batch': batch[0],
                    'intent': intent, 'raw': old_raw.decode(), 'config': json.loads(inputs)['sourceConfigSha256']}))
            for name, key in (('plan.json', 'prepared'), ('sql-source.sha256', 'source')):
                with (private / name).open('xb') as stream:
                    os.fchmod(stream.fileno(), 0o600)
                    stream.write(state[key].encode())
                    stream.flush()
                    os.fsync(stream.fileno())
            child = """import os,sys,pathlib,quota_abort
home=pathlib.Path(sys.argv[1])
quota_abort.activation.ENV_PATH=home/'.env'
quota_abort.activation.POLICY_PATH=home/'policy'
result=quota_abort.run(sys.argv[2], os.environ['LAB_BATCH'],home/'private',os.environ['LAB_SNAPSHOT'],
                       os.environ['LAB_VERIFIED'],os.environ['LAB_INPUTS'],sys.argv[3])
assert result['fenced']==(sys.argv[2]!='close')
"""
            for action in ('check', 'restore', 'restore', 'close'):
                if action == 'close':
                    boot_copy(home, active, metadata, records, environment, 1200)
                subprocess.run([sys.executable, '-c', child, str(home), action, digest(private / 'plan.json')],
                               env=environment, check=True, timeout=180)
            assert digest(active) == original_hash and metadata.read_bytes() == old_raw
            assert digest(base / ('.quota-retained-' + batch[0]) / candidate.name) == candidate_hash
            assert not (base / '.account-migration.pending').exists()
            from shared_account_storage import SharedAccountStorage
            engine = SharedAccountStorage(base, max_quota_mib=1200)
            verify_boot(engine, owner, records, environment, 1200, check_mounts=lambda:
                        check_mounted_broker(home, environment['LAB_SNAPSHOT'], 'abort', environment))
            print('quota_pre_sql_abort=true source_reopened=true candidate_retained=true broker_verified=true stale_routes_refused=true')
            return
    metadata_child = '''import os,sys
import account_quota_publication as publication
real=os.replace
def abrupt(source,destination,**kwargs):
 real(source,destination,**kwargs)
 if destination==sys.argv[2]:os._exit(23)
publication.os.replace=abrupt
''' + batch_call
    result = subprocess.run([sys.executable, '-c', metadata_child, str(base), metadata.name],
                            env=environment, capture_output=True, timeout=120)
    if result.returncode != 23:
        raise RuntimeError('Publication manifest crash fixture failed')
    with Publication(base, batch=batch) as publisher:
        view = publisher.inspect()
        assert view['state'] == 'manifest_published' and view['record']['phase'] == 'publishing'
        assert publisher.publish() == 'published_fenced'
        assert publisher.publish() == 'published_fenced'
        assert publisher.inspect()['record']['phase'] == 'published'
    assert digest(active) == candidate_hash and digest(retained) == original_hash
    assert not candidate.exists()
    assert json.loads(metadata.read_bytes()) == {**original_manifest, 'generation': new_generation, 'quota_mib': 512}
    assert (meta / ('.quota-old-' + transaction + '.json')).read_bytes() == old_raw
    assert (base / '.account-migration.pending').is_file()
    # Check actual ext4 files under the newly published image and retained old
    # image, never writable activation. Neither journal nor backup is finalized.
    mounted = base / 'verify'
    mounted.mkdir(mode=0o700)
    for image, expected_hash in ((active, candidate_hash), (retained, original_hash)):
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(image), str(mounted))
        verify_projects(mounted, records)
        command('umount', str(mounted))
        assert digest(image) == expected_hash
    assert digest(source) == original_hash and digest(staged) == candidate_hash
    boot_copy(home, active, metadata, records, environment, 512)
    with tempfile.TemporaryDirectory(prefix='zh-quota-', dir='/tmp') as cluster:
        digest_value, db, proof = run_config_trial(home, batch, intent, json.loads(metadata.read_bytes()), environment, cluster, old_raw, records, interrupted=interrupted)
    with (home / 'private' / 'sql-rollback.sha256').open('xb') as output:
        os.fchmod(output.fileno(), 0o600)
        output.write(proof.encode())
        output.flush()
        os.fsync(output.fileno())
    journal_crash('rollback')
    reverse_child = rename_child.replace("run('publish'", "run('rollback'")
    for expected in ('candidate_retained', 'source_active'):
        result = subprocess.run([sys.executable, '-c', reverse_child, str(base)], env=environment,
                                capture_output=True, timeout=120)
        if result.returncode != 23:
            raise RuntimeError('Rollback image crash fixture failed')
        with Publication(base, batch=batch) as publisher:
            view = publisher.inspect_rollback()
            assert view['state'] == expected and view['record']['phase'] == 'rolling_back'
        assert digest(candidate) == candidate_hash
        assert (base / '.account-migration.pending').is_file()
    reverse_metadata = metadata_child.replace("run('publish'", "run('rollback'")
    result = subprocess.run([sys.executable, '-c', reverse_metadata, str(base), metadata.name],
                            env=environment, capture_output=True, timeout=120)
    if result.returncode != 23:
        raise RuntimeError('Rollback manifest crash fixture failed')
    with Publication(base, batch=batch) as publisher:
        view = publisher.inspect_rollback()
        assert view['state'] == 'original_manifest_restored' and view['record']['phase'] == 'rolling_back'
        assert publisher.rollback() == 'rolled_back_fenced'
        assert publisher.rollback() == 'rolled_back_fenced'
        assert publisher.inspect_rollback()['record']['phase'] == 'rolled_back'
        try:
            publisher.publish()
        except ValueError:
            pass
        else:
            raise RuntimeError('Rolled-back transaction allowed forward publication')
    assert digest(active) == original_hash and digest(candidate) == candidate_hash
    assert not retained.exists() and metadata.read_bytes() == old_raw
    assert (base / '.account-migration.pending').is_file()
    for image, expected_hash in ((active, original_hash), (candidate, candidate_hash)):
        command('mount', '-o', 'loop,ro,noload,nodev,nosuid,noexec,noatime', str(image), str(mounted))
        verify_projects(mounted, records)
        command('umount', str(mounted))
        assert digest(image) == expected_hash
    assert digest(source) == original_hash and digest(staged) == candidate_hash
    exercise_retention(home, batch, digest_value, db, environment, records, rolled_back=True)
    if digest(active) != original_hash or digest(candidate) != candidate_hash:
        raise RuntimeError('Image changed during candidate retention')
    boot_copy(home, active, metadata, records, environment, 1200)
    run_batch_trial(root, intent, candidate_hash, environment)
    print('quota_image_batch=true verified_inputs_matched=true rollback_image_crash_resume=true rollback_manifest_crash_resume=true rollback_idempotent=true original_manifest_exact=true both_ext4_copies_preserved=true rollback_fence_retained=true')
    print('publication_image_crash_resume=true publication_manifest_crash_resume=true publication_idempotent=true retained_source_manifest=true published_ext4_verified=true publication_fence_retained=true production_ready=false')

    exercise_release(home, batch, digest_value, db, environment, proof, 'rollback', records)


def run_batch_trial(root, intent, candidate_hash, environment):
    """Exercise root locking and crash recovery for metadata only."""
    require_lab()
    base = root / 'batch'
    base.mkdir(mode=0o700)
    (base / 'account-meta').mkdir(mode=0o700)
    for lock in (base / '.storage-service.lock', base / 'account-meta/.writer.lock'):
        lock.touch(mode=0o600, exist_ok=False)
    batch = str(uuid.uuid4())
    rows = [dict(intent, owner=str(uuid.uuid4()), transaction=str(uuid.uuid4()),
                 old_generation=str(uuid.uuid4()), new_generation=str(uuid.uuid4())) for _ in range(300)]
    last = rows[-1]
    with BatchJournal(base, batch, last['owner']) as journal:
        journal.begin_batch(rows)
    child = """import os, sys
from account_quota_journal import BatchJournal
with BatchJournal(*sys.argv[1:4]) as journal:
    row = journal.read()
    journal.transition(row['transaction'], 'copying', row['old_generation'], 'verified', candidate_sha256=sys.argv[4])
    os._exit(23)
"""
    result = subprocess.run([sys.executable, '-c', child, str(base), batch, last['owner'], candidate_hash],
                            env=environment, capture_output=True, timeout=30)
    if result.returncode != 23:
        raise RuntimeError('Batch writer interruption failed')
    with BatchJournal(base, batch, last['owner']) as journal:
        expected = rows[:-1] + [dict(last, phase='verified', candidate_sha256=candidate_hash)]
        if journal.read_batch() != expected:
            raise RuntimeError('Batch journal lost owner state')
        try:
            journal.transition(last['transaction'], 'verified', last['old_generation'], 'publishing')
        except ValueError:
            pass
        else:
            raise RuntimeError('Incomplete batch allowed publication')
    print('batch_journal_records=300 batch_exit_reopen=true incomplete_batch_refused=true')


def sql_phase(directory, phase, payload):
    """Run PostgreSQL and Node as the unprivileged hosted runner, never as root."""
    require_lab()
    runner = pwd.getpwnam('runner')
    if not runner.pw_uid:
        raise RuntimeError('Unprivileged lab user required')
    binary = pathlib.Path(os.environ['LAB_PG_BIN'])
    data = directory + '/data'
    backend = pathlib.Path(__file__).resolve().parents[1] / 'apps/backend'

    def invoke(*args, **kwargs):
        return subprocess.run(['runuser', '-u', runner.pw_name, '--', *args], cwd=backend,
                              check=True, timeout=60, stdout=subprocess.PIPE, **kwargs).stdout

    if phase in ('apply', 'abort'):
        os.chown(directory, runner.pw_uid, runner.pw_gid)
        invoke(binary / 'initdb', '-D', data, '-U', 'quota_lab', '--auth-local=trust',
               '--auth-host=reject', '--no-locale', '--encoding=UTF8')
    ctl = (binary / 'pg_ctl', '-D', data, '-w', '-t', '30')
    invoke(*ctl, '-l', directory + '/pg.log', '-o',
           f"-c listen_addresses='' -k {directory} -p 5432", 'start')
    try:
        return invoke('env', 'ZAWERTUN_DISPOSABLE_SHARED_STORAGE_TEST=1', os.environ['LAB_NODE'],
                      '--import', 'tsx', 'test/quotaImageLab.ts', phase, directory,
                      input=json.dumps(payload).encode())
    finally:
        invoke(*ctl, '-m', 'fast', 'stop')


def prepare_config_trial(home, batch, environment):
    require_lab()
    import quota_config_snapshot as snapshots
    from quota_config_plan import plan_quota_config, plan_with_verified_budget
    private = home / 'private'
    private.mkdir(mode=0o700)
    env, policy = home / '.env', home / 'policy'
    old = b'STORAGE_MODE=account\nUSER_STORAGE_MB=1200\nMAX_PROJECTS=5\n'
    baseline = plan_with_verified_budget(old + b'LAB_SETTING=preserved\n', old, source_mib=122880)
    for path, data in ((env, baseline.old_env), (policy, baseline.old_policy)):
        path.write_bytes(data)
        path.chmod(0o600)
    plan = plan_quota_config(env.read_bytes(), policy.read_bytes())
    if plan != baseline or plan.old_platform_mib != 122880:
        raise RuntimeError('Unexpected rollback budget')
    tx, owner = batch
    digest_value = snapshots.capture(private, tx, env, policy, plan.old_env_sha256, plan.old_policy_sha256)
    with (private / 'absence.json').open('xb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(b'{}')
    environment['LAB_SNAPSHOT'] = digest_value
    environment['LAB_VERIFIED'] = digest(home / 'data' / '.account-migration.pending')
    environment['LAB_INPUTS'] = export_trial(home, environment, 'verified')


def export_trial(home, environment, phase):
    require_lab()
    private = home / 'private'
    digest_value = environment['LAB_SNAPSHOT']
    export_child = """import os,sys,pathlib
import quota_config_activation as activation
import quota_inputs
home=pathlib.Path(sys.argv[1])
activation.ENV_PATH=home/'.env'
activation.POLICY_PATH=home/'policy'
print(quota_inputs.export(os.environ['LAB_BATCH'],home/'private',sys.argv[2],'postgres',sys.argv[3]))
"""
    checksum = subprocess.check_output([sys.executable, '-c', export_child, str(home), digest_value, phase],
                                       env=environment, timeout=120).decode().strip()
    if checksum != digest(private / 'inputs.json'):
        raise RuntimeError('SQL hand-off digest mismatch')
    return checksum


def run_config_trial(home, batch, intent, manifest, environment, cluster, old_raw, records, *, interrupted):
    """Stop the disposable database before every config and image transition."""
    require_lab()
    from quota_config_plan import plan_quota_config
    env, policy = home / '.env', home / 'policy'
    plan = plan_quota_config(env.read_bytes(), policy.read_bytes())
    private = home / 'private'
    tx, owner = batch
    digest_value = environment['LAB_SNAPSHOT']
    checksum = export_trial(home, environment, 'published')
    if checksum != environment['LAB_INPUTS']:
        raise RuntimeError('SQL handoff changed during image publication')
    state = json.loads(sql_phase(cluster, 'apply', {
        'inputs': (private / 'inputs.json').read_text(), 'checksum': checksum,
        'intent': intent, 'raw': old_raw.decode(), 'config': plan.old_env_sha256, 'batch': tx}))
    db = state['db']
    for name, content in (('plan.json', state.pop('prepared')), ('db-summary.json', db)):
        with (private / name).open('xb') as stream:
            os.fchmod(stream.fileno(), 0o600)
            stream.write(content.encode())
            stream.flush()
            os.fsync(stream.fileno())
    approved = [digest(private / name) for name in ('plan.json', 'db-summary.json')]
    child = """import os,sys,pathlib,json
import quota_config_activation as activation
import quota_activate
home=pathlib.Path(sys.argv[1])
activation.ENV_PATH=home/'.env'
activation.POLICY_PATH=home/'policy'
real=os.replace
def interrupt(src,dst,**kwargs):
 real(src,dst,**kwargs)
 if dst==sys.argv[4]: os._exit(23)
os.replace=interrupt
expected,db=json.load(sys.stdin)
action='rollback' if sys.argv[3]=='reverse' else 'apply'
outcome=quota_activate.run(action,os.environ['LAB_BATCH'],home/'private',sys.argv[2],*sys.argv[5:])
if outcome!=('restored_fenced' if action=='rollback' else 'activated_fenced'):
 raise RuntimeError('Unexpected quota activation outcome')
saved=home/'private'/'root-inventory.json'
root=saved.read_bytes()
if json.loads(root)['owners'] != [{'owner':expected['owner'],'manifest':expected}]:
 raise RuntimeError('Published root inventory mismatch')
if root!=activation.collect_root(home/'data',os.environ['LAB_BATCH'],home/'private',sys.argv[2],db.encode(),b'{}'):
 raise RuntimeError('Root evidence changed across processes')
print('quota_activation_handoff='+action+' original_plan=true root_evidence_verified=true')
"""
    for direction, first, final in (('forward', env, (plan.new_env, plan.new_policy)),
                                     ('reverse', policy, (plan.old_env, plan.old_policy))):
        steps = [(first.name, 23, (plan.new_env, plan.old_policy)), ('', 0, final)]
        if interrupted:
            # Roll back immediately after the first replace. Policy is still old.
            steps = steps[:1] if direction == 'forward' else steps[1:]
        for stop, code, pair in steps:
            result = subprocess.run([sys.executable, '-c', child, str(home), digest_value, direction, stop, *approved],
                                    env=environment, input=json.dumps([manifest, db]).encode(), timeout=120)
            if result.returncode != code or (env.read_bytes(), policy.read_bytes()) != pair:
                raise RuntimeError('Quota config pair recovery failed')
            if not (home / 'data' / '.account-migration.pending').is_file():
                raise RuntimeError('Missing batch fence')
        if direction == 'forward' and not interrupted:
            exercise_retention(home, batch, digest_value, db, environment, records, forward_check=state['proof'])
    proof = sql_phase(cluster, 'rollback', state).decode()
    if interrupted:
        assert not (home / 'data' / ('.quota-config-' + tx + '.applied')).exists()
        assert (home / 'data' / ('.quota-config-' + tx + '.interrupted')).is_file()
        print('config_interrupted_direct_reverse=true config_sql_fixture=postgresql')
    else:
        print('config_apply_exit_resume=true config_reverse_exit_resume=true config_sql_fixture=postgresql sql_restart_replay=true')
    return digest_value, db, proof


def exercise_retention(home, batch, digest_value, db, environment, records, *, rolled_back=False, forward_check=None):
    """Kill the offline mover after each first rename. Restart with saved bytes."""
    require_lab()
    tx, owner = batch
    evidence = (home / 'private' / 'root-inventory.json').read_bytes().decode()
    child = """import os,sys,pathlib,json
import quota_config_activation as activation
import quota_retention as retention
home=pathlib.Path(sys.argv[1])
activation.ENV_PATH=home/'.env'
activation.POLICY_PATH=home/'policy'
move=retention.publication.rename_noreplace
def interrupt(*args,**kwargs):
 move(*args,**kwargs)
 os._exit(23)
if sys.argv[4]=='stop':
 retention.publication.rename_noreplace=interrupt
root,db=json.load(sys.stdin)
retention.relocate(home/'data',os.environ['LAB_BATCH'],home/'private',sys.argv[2],
                   root.encode(),db.encode(),restore=sys.argv[3]=='return',rolled_back=sys.argv[5]=='rollback')
"""
    base = home / 'data'
    directory = base / ('.quota-retained-' + tx)
    for direction, count in (('park', 2), ('return', 0)):
        for mode, code, size in (('stop', 23, 1), ('resume', 0, count)):
            result = subprocess.run([sys.executable, '-c', child, str(home), digest_value, direction, mode,
                                     'rollback' if rolled_back else 'forward'],
                                    env=environment, input=json.dumps([evidence, db]).encode(), timeout=120)
            if result.returncode != code or len(list(directory.iterdir())) != size:
                raise RuntimeError('Unexpected retained file recovery state')
            if not (base / '.account-migration.pending').is_file():
                raise RuntimeError('Missing retention fence')
        if direction == 'park':
            if forward_check:
                # Independent branch of the trial. Preserve the original transaction
                # for the complete rollback and keep the original images untouched.
                fork = home / 'release-copy'
                fork.mkdir(mode=0o700)
                subprocess.run(['cp', '-a', '--sparse=always', '--', home / 'data', home / 'private',
                                home / '.env', home / 'policy', fork], timeout=120, check=True)
                exercise_release(fork, batch, digest_value, db, environment, forward_check, 'apply', records)
                assert (base / '.account-migration.pending').is_file()
            assert os.listdir(base / 'account-images') == [owner + '.img']
            assert set(os.listdir(base / 'account-meta')) == {owner + '.json', '.writer.lock'}
    print(f'after_rollback={rolled_back} retention_rename_crash_resume=true retention_return_crash_resume=true retention_fenced=true')


def check_mounted_broker(home, snapshot, direction, environment):
    """Check all release directions through the real private broker socket."""
    require_lab()
    child = """import hashlib,os,pathlib,sys,tempfile,threading
from quota_config_plan import _POLICY
home=pathlib.Path(sys.argv[1])
os.environ.update(_POLICY.parse_policy((home/'policy').read_text()))
import quota_config_activation as activation
import quota_abort,quota_close,quota_preflight,storage
activation.ENV_PATH=home/'.env'
activation.POLICY_PATH=home/'policy'
storage.BASE=quota_close.BASE=home/'data'
batch=os.environ['LAB_BATCH']
private=home/'private'
def verify():
 if sys.argv[3]=='abort':
  plan=hashlib.sha256((private/'plan.json').read_bytes()).hexdigest()
  return quota_abort.run('verify-broker',batch,private,sys.argv[2],os.environ['LAB_VERIFIED'],
                         os.environ['LAB_INPUTS'],plan)['broker_verified']
 return quota_close.run('verify-broker',batch,sys.argv[3],private,sys.argv[2])=='broker_verified'
lock=storage.acquire_service_lock()
storage.SHARED_BINDINGS=storage.account_engine().restore_accounts()
with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
 quota_preflight.SOCKET=tmp+'/test.sock'
 with storage.BoundedStorageServer(quota_preflight.SOCKET,storage.StorageHandler) as server:
  worker=threading.Thread(target=server.serve_forever,daemon=True)
  worker.start()
  try:
   if not verify():
    raise RuntimeError('Broker state not verified')
   storage.SHARED_BINDINGS={}
   try:
    verify()
   except ValueError as exc:
    if 'routing inventory drift' not in str(exc):raise
   else:
    raise RuntimeError('Empty broker routing map accepted')
  finally:
   server.shutdown()
   worker.join()
"""
    subprocess.run([sys.executable, '-c', child, str(home), snapshot, direction],
                   env=environment, stdin=subprocess.DEVNULL, timeout=120, check=True)


def exercise_release(home, batch, digest_value, db, environment, proof, direction, records):
    """Abort immediately before release, then test lost acknowledgement after rollback."""
    require_lab()
    child = """import os,sys,pathlib,json
home=pathlib.Path(sys.argv[1])
import quota_config_activation as activation
import quota_close,quota_finalize
activation.ENV_PATH=home/'.env'
activation.POLICY_PATH=home/'policy'
quota_close.BASE=home/'data'
step=sys.argv[4]
rename=quota_finalize.publication.rename_noreplace
def interrupt(*args,**kwargs):
 if args[1]!=quota_finalize.PENDING:
  return rename(*args,**kwargs)
 if step=='before':os._exit(23)
 rename(*args,**kwargs)
 os._exit(24)
quota_finalize.publication.rename_noreplace=interrupt
args=(os.environ['LAB_BATCH'],sys.argv[3],home/'private',sys.argv[2])
if step=='lost':
 if quota_close.run('status',*args)!='archived' or quota_close.run('commit',*args)!='archived':
  raise RuntimeError('Lost acknowledgement was not recognized')
else:
 if quota_close.run('capture',*args)!='captured_fenced':
  raise RuntimeError('Journal capture failed')
 if quota_close.run('status',*args)!='pending':
  raise RuntimeError('Pending transaction not recognized')
 quota_close.run('commit',*args)
"""
    base = home / 'data'
    marker = base / '.account-migration.pending'
    original = marker.read_bytes()
    if (home / 'private' / 'db-summary.json').read_bytes() != db.encode():
        raise RuntimeError('SQL evidence changed before closure')
    proof_path = home / 'private' / ('sql-' + direction + '.sha256')
    if direction == 'rollback':
        if proof_path.read_bytes() != proof.encode():
            raise RuntimeError('Rollback proof changed during image recovery')
    else:
        with proof_path.open('xb') as output:
            os.fchmod(output.fileno(), 0o600)
            output.write(proof.encode())
            output.flush()
            os.fsync(output.fileno())
    archived = base / ('.quota-closed-' + batch[0] + '-' + direction)
    for step, expected in [('before', 23), ('after', 24), ('lost', 0)]:
        result = subprocess.run([sys.executable, '-c', child, str(home), digest_value, direction, step],
                                env=environment, stdin=subprocess.DEVNULL, timeout=120)
        if result.returncode != expected:
            raise RuntimeError('Quota finalization did not reach expected interruption')
        assert (home / 'private' / ('journal-' + direction + '.json')).read_bytes() == original
        if step == 'before':
            assert marker.read_bytes() == original and not archived.exists()
        else:
            assert not marker.exists() and archived.read_bytes() == original
    from shared_account_storage import SharedAccountStorage
    quota = 512 if direction == 'apply' else 1200
    engine = SharedAccountStorage(base, max_quota_mib=quota)
    def check_mounts():
        check_mounted_broker(home, digest_value, direction, environment)

    verify_boot(engine, batch[1], records, environment, quota, check_mounts=check_mounts)
    print(f'quota_close_direction={direction} before_rename_fenced=true after_rename_checked=true lost_commit_replayed=true boot_after_release=true mounts_verified=true broker_verified=true stale_routes_refused=true')


def run_worker_trial(root):
    """Use a fresh real ext4 source and the actual unprivileged systemd worker."""
    require_lab()
    import quota_candidate
    import quota_config_activation as activation
    import quota_config_snapshot as snapshots
    import quota_prepare
    from quota_config_plan import plan_quota_config
    from quota_inputs import export
    from shared_account_storage import MIB
    home = root / 'worker-test'
    base = home / 'data'
    meta, images = base / 'account-meta', base / 'account-images'
    private = home / 'private'
    owner, project, batch, generation = (str(uuid.uuid4()) for _ in range(4))
    tree = home / 'fixture' / project
    for path in (meta, images, private, tree):
        path.mkdir(mode=0o700, parents=True)
    (tree / 'index.html').write_bytes(b'isolated quota test')
    os.chown(tree, 23001, 23001)
    image = images / (owner + '.img')
    with image.open('xb') as output:
        output.truncate(768*MIB)
    command('mkfs.ext4', '-q', '-F', '-d', str(tree.parent), str(image))
    original = digest(image)
    data = dict(owner=owner, generation=generation, quota_mib=768, state='ready',
                projects={project: dict(uid=23001, state='ready')})
    env, policy = home / '.env', home / 'policy'
    settings = b'STORAGE_MODE=account\nUSER_STORAGE_MB=768\nMAX_PROJECTS=5\nPLATFORM_STORAGE_MB=122880\n'
    for path, raw in ((env, settings), (policy, settings), (base/'.storage-service.lock', b''),
                      (meta/'.writer.lock', b''), (private/'absence.json', b'{}'),
                      (meta/(owner+'.json'), json.dumps(data, separators=(',', ':')).encode())):
        path.write_bytes(raw)
        path.chmod(0o600)
    plan = plan_quota_config(settings, settings)
    snapshot = snapshots.capture(private, batch, env, policy, plan.old_env_sha256, plan.old_policy_sha256)
    saved = activation.ENV_PATH, activation.POLICY_PATH, quota_candidate.STAGING
    try:
        activation.ENV_PATH, activation.POLICY_PATH, quota_candidate.STAGING = env, policy, private
        result = quota_prepare.prepare(batch, private, snapshot)
        assert result == quota_prepare.prepare(batch, private, snapshot)
        assert result['verified'] == 1 and result['fenced']
        assert result['journal_sha256'] == digest(base / '.account-migration.pending')
        assert digest(image) == original
        assert export(batch, private, snapshot, 'postgres', 'verified') == digest(private/'inputs.json')
        print('quota_systemd_worker=true prepared_journal_replayed=true source_preserved=true')
    finally:
        activation.ENV_PATH, activation.POLICY_PATH, quota_candidate.STAGING = saved
