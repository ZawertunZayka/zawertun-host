"""GitHub-hosted PHP/SFTP handoff across an actual shared ext4 cutover."""
import os
from pathlib import Path
import sys
import time
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import quota_runtime as q
import quota_runtime_storage as pools


def trial(direction):
    assert direction in ('abort', 'apply')
    env = os.environ
    if (os.geteuid() != 0 or not __debug__ or env.get('GITHUB_ACTIONS') != 'true'
            or env.get('CI') != 'true' or env.get('RUNNER_ENVIRONMENT') != 'github-hosted'
            or env.get('ZAWERTUN_DISPOSABLE_DOCKER_TESTS') != '1'):
        raise PermissionError('Disposable CI only')
    token, project, owner = env['ZH_NATIVE_TOKEN'], env['ZH_NATIVE_PROJECT'], env['ZH_NATIVE_OWNER']
    for value in (token, project, owner):
        q.identity(value)
    marker = Path('/opt/zawertun-host/data') / ('.native-sftp-' + project)
    assert marker.read_text().strip() == token + ':' + project
    php, pg = env['ZH_PHP_ID'], env['ZH_NATIVE_POSTGRES_ID']
    label = '{{index .Config.Labels "zawertun.disposable-native-sftp"}}'
    for name, cid in [('zh-postgres', pg), ('zh-runtime', env['ZH_NATIVE_BROKER_ID']), ('zh-p-' + project, php)]:
        actual = q.docker('inspect', '--format', '{{.Id}}:' + label, name).decode().strip()
        assert actual == cid + ':' + token
    volume = env['ZH_NATIVE_SOCKET_VOLUME']
    mount = q.docker('volume', 'inspect', '--format', '{{.Mountpoint}}', volume).decode().strip()
    q.SOCKET = mount + '/runtime.sock'
    assert q.SOCKET == env['ZH_NATIVE_SOCKET'] and Path(q.SOCKET).is_socket()
    # No MariaDB service in this component lab. Still reject any other workload.
    q.BASE = {'zh-postgres', 'zh-runtime'}
    rows = q.approved()
    assert len(rows) == 1 and rows[0]['owner'] == owner and rows[0]['project'] == project
    assert rows[0]['container'] == php and rows[0]['sftp']
    assert q.run('preview') == dict(read_only=True, approved=2, running=2)

    def update(table, values, key):
        # Both selectors are canonical UUIDs belonging to the isolated fixture.
        stmt = f"UPDATE {table} SET {values} WHERE id='{key}' RETURNING id"
        result = q.docker('exec', pg, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
                          '-U', 'zawertun', '-d', 'zawertun', '-c', stmt)
        assert result.decode().strip() == key

    batch = str(uuid4())
    evidence = pools.HOME / ('private-' + direction)
    evidence.mkdir(mode=0o700)

    def phase(action, digest=None, snapshot=None, proofs=()):
        return q.run(action, batch, evidence, direction, snapshot, digest, *proofs)

    captured = phase('capture')
    assert captured['previously_running'] == 2
    digest = captured['runtime_sha256']
    assert phase('drain', digest) == dict(stopped=2)
    assert phase('drain', digest) == dict(stopped=0)
    for table, values, key, reset in (
            ('users', 'disabled=true', owner, 'disabled=false'),
            ('users', 'banned=true,banned_until=null', owner, 'banned=false'),
            ('users', "banned=true,banned_until=now()+interval '1 day'", owner,
             "banned_until=now()-interval '1 day'"),
            ('projects', 'memory_mb=64', project, 'memory_mb=128'),
            ('projects', "status='stopped'", project, "status='running'")):
        update(table, values, key)
        assert q.approved() == []
        try:
            phase('resume', digest)
        except ValueError as exc:
            assert 'Inventory drift' in str(exc)
        else:
            raise AssertionError('Changed policy admitted a restart')
        assert not q.observe(True)[1]
        update(table, reset, key)
        assert q.approved() == rows
    with pools.cutover(batch, evidence, pg, env['ZH_NATIVE_BROKER_ID'], direction) as (snapshot, proofs):
        # A stale broker must not admit even the first PHP container.
        routes = pools.storage.SHARED_BINDINGS
        pools.storage.SHARED_BINDINGS = {}
        try:
            phase('resume', digest, snapshot, proofs)
        except ValueError as exc:
            assert 'routing inventory drift' in str(exc)
        else:
            raise AssertionError('Empty routing table admitted a restart')
        assert not q.observe(True)[1]
        pools.storage.SHARED_BINDINGS = routes
        assert phase('resume', digest, snapshot, proofs) == dict(started=2, verified_running=2)
    # Verify a response via PHP-FPM, not just Docker's Running flag.
    root = Path('/opt/zawertun-host/data/projects') / project
    with (root / (direction + '.php')).open('x') as out:
        out.write('<?php echo "ready";')
        os.fchmod(out.fileno(), 0o644)
    for _ in range(20):
        if q.docker('exec', php, 'php', '-r',
                    f'echo @file_get_contents("http://127.0.0.1:8080/{direction}.php");') == b'ready':
            return
        time.sleep(0.25)
    raise RuntimeError('No PHP response after handoff')


if __name__ == '__main__':
    trial(sys.argv[1])
    print('handoff_ok')
