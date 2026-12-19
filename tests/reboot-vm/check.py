"""Private guest-only test, using a fresh Docker daemon and actual storage unit."""
import json
import os
from pathlib import Path
import subprocess
import tarfile
import time
import traceback
import uuid

BASE = Path('/opt/zawertun-host/data')
PENDING = BASE / '.account-migration.pending'
STATE = Path('/root/zh-phase.json')
STORAGE = 'zawertun-storage.service'
SOCKET = '/run/zawertun-storage/storage.sock'


def run(*args):
    return subprocess.check_output(args, timeout=40, text=True).strip()


def prop(service, name):
    return run('systemctl', 'show', '-p', name, '--value', service)


def request(status=200, **payload):
    reply = run('curl', '-q', '--silent', '--show-error', '--max-time', '20',
                '--unix-socket', SOCKET, '-w', '\n%{http_code}',
                '-d', json.dumps(payload), 'http://localhost/')
    body, code = reply.rsplit('\n', 1)
    assert int(code) == status, (code, payload['op'])
    return json.loads(body)


def provision(data):
    for i, (project, owner) in enumerate(data['bindings'].items(), 1):
        args = dict(id=project, account=owner)
        assert request(op='account-allocate', account_quota_mb=512, **args)['ok']
        request(op='write', path='index.html', content=project, **args)
        if i % 50 == 0:
            print('ZH_ALLOCATED', i)
    if len(set(data['bindings'].values())) == 1:
        request(400, op='account-allocate', account_quota_mb=512, id=str(uuid.uuid4()), account=data['owner'])
    with tarfile.open('/root/probe.tar', 'x') as archive:
        archive.add(Path('/usr/bin/busybox').resolve(), arcname='busybox')
    run('docker', 'import', '/root/probe.tar', 'zh-probe:lab')
    source = BASE / 'projects' / next(iter(data['bindings']))
    data['container'] = run('docker', 'run', '--pull=never', '-d', '--name', 'zh-boot-reader',
                            '--network=none', '--restart=always', '--init', '--stop-timeout=3', '--read-only', '--user=1000:1000',
                            '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=64',
                            '--memory=32m', '--mount', f'type=bind,src={source},dst=/site,readonly',
                            'zh-probe:lab', '/busybox', 'sleep', '3600')


def healthy(data):
    assert prop(STORAGE, 'ActiveState') == prop('docker.service', 'ActiveState') == 'active'
    ready = int(prop(STORAGE, 'ActiveEnterTimestampMonotonic'))
    start = int(prop('docker.service', 'ExecMainStartTimestampMonotonic'))
    assert 0 < ready <= start
    assert 'apparmor' in run('docker', 'info', '--format', '{{json .SecurityOptions}}')
    assert Path('/sys/fs/cgroup/cgroup.controllers').exists()
    if data['phase'] == 'provision':
        provision(data)
    status = request(op='quota-status')
    owners = sorted(set(data['bindings'].values()))
    assert status['account_pool_ids'] == owners
    assert status['max_projects'] == 2 and status['account_quota_mb'] == 512
    assert status['active_storage_reserved'] == len(owners) * 512 * 1024**2
    assert status['active_storage_limit'] == 160 * 1024**3
    for project, owner in data['bindings'].items():
        assert request(op='read', id=project, account=owner, path='index.html')['content'] == project
        assert run('curl', '-q', '-fsS', '--unix-socket', SOCKET,
                   'http://localhost/public/' + project + '/index.html') == project
        run('findmnt', '-n', '--mountpoint', str(BASE / 'projects' / project))
    run('findmnt', '-n', '--mountpoint', str(BASE / 'mariadb'))
    for _ in range(50):
        if run('docker', 'inspect', '-f', '{{.State.Running}}', data['container']) == 'true':
            break
        time.sleep(.2)
    # Match PROJECT_PIDS in the school template. OCI exec creates transient
    # tasks in the target cgroup, even when running a single busybox applet.
    pid = int(run('docker', 'inspect', '-f', '{{.State.Pid}}', data['container']))
    assert pid > 1
    group = Path('/proc', str(pid), 'cgroup').read_text().strip()
    assert group.startswith('0::/') and data['container'] in group
    cgroup = Path('/sys/fs/cgroup') / group.removeprefix('0::/')
    assert (cgroup / 'pids.max').read_text().strip() == '64'
    try:
        for _ in range(10):
            assert run('docker', 'exec', data['container'], '/busybox', 'cat',
                       '/site/index.html') == next(iter(data['bindings']))
    finally:
        peak_pids = int((cgroup / 'pids.peak').read_text())
        events = dict(line.split() for line in (cgroup / 'pids.events').read_text().splitlines())
        print('ZH_READER', 'peak_tasks', peak_pids, 'refusals', events['max'])
    assert 0 < peak_pids <= 64 and int(events['max']) == 0
    service_report = ''
    if Path('/root/services.py').is_file():
        from services import verify_services
        service_report = verify_services(data, request)
    if data['phase'] == 'restored':
        with PENDING.open('x') as marker:
            marker.write(data['owner'])
    assert prop(STORAGE, 'NRestarts') == '0'
    begin = int(prop(STORAGE, 'ExecMainStartTimestampMonotonic'))
    peak = int(prop(STORAGE, 'MemoryPeak'))
    assert 0 < begin < ready and 0 < peak <= 512 * 1024**2
    assert int(dict(line.split() for line in Path('/proc/vmstat').read_text().splitlines())['oom_kill']) == 0
    return (f'pools={len(owners)} bindings={len(data["bindings"])} quota_mib=512 '
            f'storage_ready_us={ready} docker_start_us={start} storage_startup_us={ready-begin} '
            f'broker_peak_bytes={peak} oom_kills=0 reader_peak_tasks={peak_pids} pids_refusals=0' + service_report)


def fenced(data):
    assert PENDING.read_text() == data['owner']
    assert int(prop(STORAGE, 'ExecMainStatus')) != 0
    assert 'Storage migration requires recovery before startup' in run(
        'journalctl', '-q', '-b', '-u', STORAGE, '--no-pager')
    assert prop('docker.service', 'ActiveState') in ('failed', 'inactive')
    assert int(prop('docker.service', 'ExecMainStartTimestampMonotonic')) == 0
    assert not Path(SOCKET).exists()
    assert not any(os.path.ismount(BASE / 'projects' / p) for p in data['bindings'])
    # Preserve the synthetic barrier. This never repairs a real interrupted migration.
    run('systemctl', 'stop', STORAGE)
    PENDING.rename('/root/zh-lab-fence')
    return 'docker_started=false'


def check():
    count = int(Path('/root/pools').read_text())
    assert count in (1, 300)
    if STATE.exists():
        data = json.loads(STATE.read_text())
    else:
        owners = [str(uuid.uuid4()) for _ in range(count)]
        bindings = {str(uuid.uuid4()): owner for owner in owners}
        if count == 1:
            bindings[str(uuid.uuid4())] = owners[0]
        data = dict(phase='provision', boots=[], owner=owners[0], bindings=bindings)
    assert len(set(data['bindings'].values())) == count
    assert len(data['bindings']) == max(2, count)
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    phase = data['phase']
    assert boot not in data['boots']
    data['boots'].append(boot)
    result = fenced(data) if phase == 'fenced' else healthy(data)
    data['phase'] = {'provision': 'restored', 'restored': 'fenced', 'fenced': 'recovered',
                     'recovered': 'done'}[phase]
    STATE.write_text(json.dumps(data))
    os.sync()
    print('ZH_BOOT_OK', phase, result)
    return 'poweroff' if phase == 'recovered' else 'reboot'


if __name__ == '__main__':
    if (not __debug__ or os.getuid() != 0 or run('systemd-detect-virt') != 'kvm'
            or Path('/sys/class/dmi/id/product_serial').read_text().strip() != 'ZH-DISPOSABLE-REBOOT'):
        raise SystemExit('Disposable guest only')
    try:
        action = check()
    except Exception:
        traceback.print_exc()
        subprocess.run(['journalctl', '-b', '--no-pager', '-u', STORAGE, '-u', 'docker.service',
                        '-u', 'zawertun-host-guard.service', '-n', '32'])
        action = 'poweroff'
    run('systemctl', '--no-block', action)
