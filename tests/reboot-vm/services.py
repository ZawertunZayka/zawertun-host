"""Private offline guest. Check durable SQL rows and actual PHP-FPM requests."""
import json
import os
from pathlib import Path
import re
import secrets
import struct
import subprocess
import time

BASE = Path('/opt/zawertun-host/data')
PG = 'postgres'
MARIA = 'mariadb'
PHP = 'php'
LIMITS = {PG: (256, 80, '0.5'), MARIA: (384, 100, '0.5'), PHP: (128, 64, '0.25')}


def docker(*options, env=None, stdin=None, timeout=30):
    # Never relay credentials, query contents or container output to the host.
    process = subprocess.run(['docker', *options], env=env, input=stdin,
                             capture_output=True, timeout=timeout)
    if process.returncode:
        categories = ('no such image', 'permission denied', 'invalid reference', 'no space left',
                      'not running', 'no such file', 'container name', 'invalid mount', 'procReady',
                      'connection refused', 'cannot allocate memory', 'not found', 'access denied')
        detail = next((msg for msg in categories if msg.lower().encode() in process.stderr.lower()), 'unknown')
        raise RuntimeError(f'Docker {options[0]} failed with status {process.returncode} ({detail})')
    return process.stdout


def launch(name, mounts, command, *settings, password_var=None):
    memory, pids, cpu = LIMITS[name]
    # Docker's containerd store may import an OCI archive without its short tag.
    # This offline guest has a single loader. Use the exact newly imported ID.
    def images():
        return set(docker('image', 'ls', '-aq', '--no-trunc').decode().splitlines())

    before = images()
    docker('load', '-i', '/mnt/seed/' + name + '.tar', timeout=120)
    image, = images() - before
    assert re.fullmatch('sha256:[a-f0-9]{64}', image)
    env = os.environ.copy()
    if password_var:
        env[password_var] = secrets.token_hex(32)
        settings += ('--env', password_var)
    return docker('run', '-d', '--pull=never', '--network=none', '--restart=unless-stopped',
                  '--security-opt=no-new-privileges', '--name=zh-reboot-' + name,
                  '--memory', f'{memory}m', '--pids-limit', str(pids), '--cpus', cpu,
                  '--log-opt=max-size=5m', '--log-opt=max-file=2',
                  *mounts, *settings, image, *command, env=env).decode().strip()


def start_services(data, request):
    project, owner = next(iter(data['bindings'].items()))
    request(op='write', id=project, account=owner, path='boot.php',
            content='<?php echo PHP_SAPI . ":" . file_get_contents(__DIR__ . "/index.html");')
    pg = launch(PG, ['-v', 'zh-reboot-pg:/var/lib/postgresql/data'],
                ['postgres', '-c', 'shared_buffers=64MB', '-c', 'max_connections=40'],
                '-e', 'POSTGRES_DB=zawertun', '-e', 'POSTGRES_USER=zawertun',
                '-e', 'POSTGRES_HOST_AUTH_METHOD=scram-sha-256', password_var='POSTGRES_PASSWORD')
    maria = launch(MARIA, ['--mount', f'type=bind,src={BASE}/mariadb,dst=/var/lib/mysql',
                           '-v', 'zh-reboot-socket:/run/mysqld'],
                   ['--innodb-buffer-pool-size=96M', '--max-connections=50',
                    '--performance-schema=OFF', '--skip-name-resolve', '--local-infile=0',
                    '--max-allowed-packet=20M'], password_var='MARIADB_ROOT_PASSWORD')
    php = launch(PHP, ['--mount', f'type=bind,src={BASE}/projects/{project},dst=/var/www/html,readonly',
                       '-v', '/opt/zh-lab/php.ini:/usr/local/etc/php/conf.d/hosting.ini:ro',
                       '-v', '/opt/zh-lab/pool.conf:/usr/local/etc/php-fpm.d/zz-hosting.conf:ro'],
                 ['php-fpm', '-F'], '--user=1000:1000', '--read-only', '--cap-drop=ALL',
                 '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=16m')
    return {PG: pg, MARIA: maria, PHP: php}


def query(name, container, sql):
    args = (['psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'zawertun', '-d', 'zawertun']
            if name == PG else ['sh', '-ec', 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb '
                                '--protocol=socket -uroot --batch --skip-column-names'])
    return docker('exec', '-i', container, *args, stdin=sql.encode()).decode().strip()


def wait_ready(name, container):
    # A temporary initialization server can accept SQL before PID 1 has
    # finished preparing the data directory. Wait for the final process.
    expected = {PG: b'postgres', MARIA: b'mariadbd', PHP: b'php-fpm'}[name]
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        try:
            if docker('exec', container, 'cat', '/proc/1/comm').strip() == expected:
                if name == PHP or query(name, container, 'SELECT 1;') == '1':
                    return
        except RuntimeError:
            pass
        time.sleep(.5)
    raise RuntimeError(f'{name} startup deadline exceeded')


def verify_sql(name, container, data):
    table = 'boot_projects' if name == PG else 'zh_boot.boot_projects'
    rows = sorted(data['bindings'].items())
    if data['phase'] == 'provision':
        setup = '' if name == PG else 'CREATE DATABASE zh_boot;'
        # Only UUIDs generated by this guest, never identifiers from a live site.
        values = ','.join(f"('{p}','{o}')" for p, o in rows)
        query(name, container, setup + f'CREATE TABLE {table} (project char(36) PRIMARY KEY, owner_id char(36));'
              f'INSERT INTO {table} VALUES {values};')
    saved = query(name, container, f"SELECT concat(project,':',owner_id) FROM {table};")
    assert sorted(saved.splitlines()) == [p + ':' + o for p, o in rows], name


def record(kind, payload=b''):
    return struct.pack('!BBHHBB', 1, kind, 1, len(payload), 0, 0) + payload


def verify_fpm(container, project):
    params = {b'REQUEST_METHOD': b'GET', b'SCRIPT_FILENAME': b'/var/www/html/boot.php',
              b'SCRIPT_NAME': b'/boot.php', b'SERVER_PROTOCOL': b'HTTP/1.1'}
    body = b''.join(bytes([len(k), len(v)]) + k + v for k, v in params.items())
    packet = record(1, struct.pack('!HB5x', 1, 0)) + record(4, body) + record(4) + record(5)
    # The CLI only transports the FastCGI frame on loopback. FPM executes the script.
    raw = docker('exec', '-i', container, 'php', '-r',
                 '$s=stream_socket_client("tcp://127.0.0.1:9000",$e,$m,3);'
                 'fwrite($s,stream_get_contents(STDIN));fpassthru($s);', stdin=packet, timeout=10)
    output = bytearray()
    while raw:
        version, kind, request, size, pad, _ = struct.unpack('!BBHHBB', raw[:8])
        assert (version, request) == (1, 1) and len(raw) >= 8 + size + pad
        payload, raw = raw[8:8+size], raw[8+size+pad:]
        if kind == 3:
            assert not raw and size == 8 and payload[:5] == bytes(5)
            assert output.partition(b'\r\n\r\n')[2] == b'fpm-fcgi:' + project.encode()
            return
        assert kind == 6
        output.extend(payload)
    raise AssertionError('Incomplete FastCGI response')


def verify_services(data, request):
    if (not __debug__ or os.geteuid() != 0
            or Path('/sys/class/dmi/id/product_serial').read_text().strip() != 'ZH-DISPOSABLE-REBOOT'):
        raise SystemExit('Disposable guest only')
    if data['phase'] == 'provision':
        data['services'] = start_services(data, request)
    report = ''
    measurements = []
    for name in LIMITS:
        container = data['services'][name]
        wait_ready(name, container)
        if name == PHP:
            verify_fpm(container, next(iter(data['bindings'])))
        else:
            verify_sql(name, container, data)
        state = json.loads(docker('inspect', container))[0]
        assert state['Id'] == container and state['State']['Running'] and not state['State']['OOMKilled']
        assert state['HostConfig']['NetworkMode'] == 'none' and state['AppArmorProfile'] == 'docker-default'
        assert state['RestartCount'] == 0
        pid = state['State']['Pid']
        group = Path('/proc', str(pid), 'cgroup').read_text().strip()
        assert group.startswith('0::/') and container in group
        cg = Path('/sys/fs/cgroup') / group.removeprefix('0::/')
        memory, pids, cpu = LIMITS[name]
        assert int((cg / 'memory.max').read_text()) == memory * 1024**2
        assert int((cg / 'pids.max').read_text()) == pids
        quota, period = map(int, (cg / 'cpu.max').read_text().split())
        assert quota / period == float(cpu)
        for filename, event in (('pids.events', 'max'), ('memory.events', 'oom_kill')):
            counters = dict(line.split() for line in (cg / filename).read_text().splitlines())
            assert int(counters[event]) == 0, (name, filename, event)
        peak = int((cg / 'memory.peak').read_text())
        assert peak > 0
        measurements.append(f'{name}_peak_bytes={peak}')
        report += f' {name}=ok'
    return report + f" rows_per_db={len(data['bindings'])}" + " " + " ".join(measurements)
