#!/usr/bin/env python3
"""Local, temporary static-delivery microbenchmark; never contacts a live stack.

For a compatible experimental server, pass --server-command followed by its
argv. {socket} and {base} expand to fresh paths in the temporary fixture. The
server must serve GET /public/<uuid>/index.html over that Unix socket and read
the files in {base}/projects/<uuid>; it must not require privileged mounts.
"""
import argparse
import collections
import concurrent.futures
import http.client
import importlib.util
import json
import multiprocessing
import os
import pathlib
import socket
import subprocess
import tempfile
import threading
import time
import uuid

REPO = pathlib.Path(__file__).resolve().parents[1]


def python_server(socket_path, base):
    import sys
    sys.path.insert(0, str(REPO / 'scripts'))
    spec = importlib.util.spec_from_file_location('zawertun_storage', REPO / 'scripts/storage.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.BASE = pathlib.Path(base)
    # Fixtures are ordinary temporary directories, not ext4 loop mounts. This
    # override lives only in the child process and does not change source code.
    module.os.path.ismount = lambda path: True
    module.BoundedStorageServer(socket_path, module.StorageHandler).serve_forever()


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path, on_connect=None):
        super().__init__('localhost', timeout=10)
        self.socket_path = path
        self.on_connect = on_connect

    def connect(self):
        if self.on_connect:
            self.on_connect('attempts')
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.socket_path)
        if self.on_connect:
            self.on_connect('success')


def proc_metrics(pid):
    result = {}
    status = pathlib.Path(f'/proc/{pid}/status').read_text()
    for line in status.splitlines():
        if line.startswith(('VmRSS:', 'VmHWM:', 'Threads:')):
            key, value = line.split(':', 1)
            result[key] = value.strip()
    stat = pathlib.Path(f'/proc/{pid}/stat').read_text().rsplit(')', 1)[1].split()
    result['cpu_ticks'] = int(stat[11]) + int(stat[12])
    try:
        result['io'] = {key: int(value.strip()) for key, value in
                        (line.split(':', 1) for line in pathlib.Path(f'/proc/{pid}/io').read_text().splitlines())}
    except OSError:
        result['io'] = None
    return result


def percentile(values, fraction):
    return round(values[int((len(values) - 1) * fraction)], 3) if values else None


def cgroup_metrics():
    # Read the benchmark's own v2 scope, never any unrelated cgroup.
    entry = next((line[3:] for line in pathlib.Path('/proc/self/cgroup').read_text().splitlines()
                  if line.startswith('0::')), None)
    if entry is None:
        return None
    root = pathlib.Path('/sys/fs/cgroup') / entry.lstrip('/')
    result = {}
    for name in ('cpu.max', 'cpu.stat', 'memory.max', 'memory.swap.max', 'memory.current',
                 'memory.peak', 'memory.events', 'io.stat'):
        try:
            result[name] = (root / name).read_text().strip()
        except OSError:
            result[name] = None
    result['cpu_affinity'] = sorted(os.sched_getaffinity(0))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--requests', type=int, default=3000)
    parser.add_argument('--concurrency', type=int, nargs='+', default=[1, 4, 16])
    parser.add_argument('--verify-target-limits', action='store_true',
                        help='Require 4 logical CPUs and an enclosing v2 scope with 13 GiB memory, no swap and 400%% CPU quota')
    parser.add_argument('--synchronize-first-wave', action='store_true',
                        help='Synchronize the first wave of simulated clients before connecting')
    parser.add_argument('--keepalive', action='store_true',
                        help='Reuse one HTTPConnection per client thread when the server permits it; no retries')
    parser.add_argument('--server-command', nargs=argparse.REMAINDER, help='Last option: experimental server argv with {socket} and {base} placeholders')
    args = parser.parse_args()
    if not 1 <= args.requests <= 100000 or any(not 1 <= n <= 512 for n in args.concurrency):
        parser.error('requests must be 1..100000 and concurrency 1..512')
    if args.server_command is not None and (not args.server_command or not any('{socket}' in item for item in args.server_command)):
        parser.error('--server-command must reference {socket}')
    initial_cgroup = cgroup_metrics()
    if args.verify_target_limits:
        if (initial_cgroup is None or len(initial_cgroup['cpu_affinity']) != 4
                or initial_cgroup['memory.max'] != str(13 * 1024**3)
                or initial_cgroup['memory.swap.max'] != '0'
                or initial_cgroup['cpu.max'] != '400000 100000'):
            parser.error('target limits absent: expected four logical CPUs, memory.max=13 GiB, memory.swap.max=0 and cpu.max=400000 100000')

    with tempfile.TemporaryDirectory(prefix='zh-storage-bench-') as tmp:
        base = pathlib.Path(tmp)
        identifiers = [str(uuid.uuid4()) for _ in range(300)]
        for project_id in identifiers:
            root = base / 'projects' / project_id
            root.mkdir(parents=True)
            (root / 'index.html').write_bytes((project_id.encode() + b':' + b'x' * 1024)[:1024])
        # A hardlink to an unrelated fixture intentionally probes differences
        # in policy. It is not representative of separate ext4 loop mounts.
        outside = base / 'external-sentinel'
        outside.write_bytes(b'isolated-security-sentinel')
        first_root = base / 'projects' / identifiers[0]
        os.symlink(outside, first_root / 'symlink-probe')
        os.link(outside, first_root / 'hardlink-probe')
        socket_path = str(base / 'storage.sock')
        if args.server_command:
            command = [item.replace('{socket}', socket_path).replace('{base}', str(base)) for item in args.server_command]
            process = subprocess.Popen(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            pid = process.pid
            implementation = 'external experimental server'
        else:
            process = multiprocessing.get_context('fork').Process(target=python_server, args=(socket_path, tmp))
            process.start()
            pid = process.pid
            implementation = 'existing Python storage broker static HTTP handler'
        try:
            for _ in range(250):
                if pathlib.Path(socket_path).is_socket():
                    break
                if not pathlib.Path(f'/proc/{pid}').exists():
                    raise RuntimeError('server exited before opening fixture socket')
                time.sleep(.02)
            else:
                raise RuntimeError('server did not open fixture socket')

            thread_local = threading.local()
            connection_stats = collections.Counter()
            connection_lock = threading.Lock()
            connection_objects = []
            def observe_connection(key):
                with connection_lock:
                    connection_stats[key] += 1

            def request(index):
                start = time.perf_counter()
                connection = getattr(thread_local, 'connection', None) if args.keepalive else None
                if connection is None:
                    connection = UnixHTTP(socket_path, observe_connection)
                    if args.keepalive:
                        thread_local.connection = connection
                        with connection_lock:
                            connection_objects.append(connection)
                try:
                    connection.request('GET', f'/public/{identifiers[index % len(identifiers)]}/index.html')
                    response = connection.getresponse()
                    body = response.read()
                    expected = (identifiers[index % len(identifiers)].encode() + b':' + b'x' * 1024)[:1024]
                    status = str(response.status) if response.status != 200 or body == expected else 'incorrect-body'
                except Exception as error:
                    status = f'client-{type(error).__name__}'
                    connection.close()
                    if args.keepalive:
                        thread_local.connection = None
                finally:
                    if not args.keepalive:
                        connection.close()
                return status, (time.perf_counter() - start) * 1000

            for index in range(300):
                status, _ = request(index)
                if status != '200':
                    raise RuntimeError(f'warmup failed: {status}')
            if args.keepalive:
                # The main-thread warmup connection must not occupy a server
                # slot during the measured waves.
                thread_local.connection.close()
                del thread_local.connection
                connection_objects.clear()

            def security_request(path, method='GET'):
                connection = UnixHTTP(socket_path)
                try:
                    connection.request(method, path)
                    response = connection.getresponse()
                    body = response.read()
                    return {'status': response.status, 'sentinel_exposed': b'isolated-security-sentinel' in body}
                finally:
                    connection.close()
            def admission_stats():
                connection = UnixHTTP(socket_path)
                try:
                    connection.request('GET', '/_metrics')
                    response = connection.getresponse()
                    if response.status != 200:
                        response.read()
                        return None
                    value = json.loads(response.read())
                    if set(value) != {'queue_full', 'queue_wait_timeout'} or any(
                            not isinstance(item, int) or item < 0 for item in value.values()):
                        raise RuntimeError('invalid static admission metrics')
                    return value
                finally:
                    connection.close()
            project = identifiers[0]
            isolation = {
                'encoded_traversal': security_request(f'/public/{project}/%2e%2e/%2e%2e/external-sentinel'),
                'symlink': security_request(f'/public/{project}/symlink-probe'),
                'hardlink_same_filesystem': security_request(f'/public/{project}/hardlink-probe'),
                'unknown_project': security_request(f'/public/{uuid.uuid4()}/index.html'),
                'head': security_request(f'/public/{project}/index.html', 'HEAD'),
            }
            if any(isolation[name]['status'] != 404 or isolation[name]['sentinel_exposed']
                   for name in ('encoded_traversal', 'symlink', 'unknown_project', 'hardlink_same_filesystem')):
                raise RuntimeError(f'path isolation failed: {isolation}')
            if isolation['head'] != {'status': 200, 'sentinel_exposed': False}:
                raise RuntimeError(f'HEAD check failed: {isolation["head"]}')
            result = {
                'implementation': implementation,
                'fixture': '300 temporary directories, 1 KiB file each, warm page cache, Unix HTTP socket; simulated mount status',
                'limitations': ['microbenchmark only', '300 synthetic project directories, not authenticated users', 'client and server share one machine', 'no Caddy, database, Docker, ext4 loop mounts or real disk workload', 'cgroup memory.peak includes fixture setup and client', 'same-filesystem hardlink probe differs from separate production ext4 project mounts'],
                'python': os.sys.version,
                'os': os.uname().sysname + ' ' + os.uname().release,
                'cpu_model': next((line.split(':', 1)[1].strip() for line in pathlib.Path('/proc/cpuinfo').read_text().splitlines() if line.startswith('model name')), 'unknown'),
                'clock_ticks_per_second': os.sysconf('SC_CLK_TCK'),
                'keepalive_requested': args.keepalive,
                'cgroup_initial': initial_cgroup,
                'path_isolation': isolation,
                'runs': [],
            }
            for concurrency in args.concurrency:
                before = proc_metrics(pid)
                cgroup_before = cgroup_metrics()
                admission_before = admission_stats()
                with connection_lock:
                    connections_before = dict(connection_stats)
                gate = threading.Barrier(min(args.requests, concurrency), timeout=30) if args.synchronize_first_wave else None
                def measured(index):
                    if gate is not None and index < gate.parties:
                        gate.wait()
                    return request(index)
                start = time.perf_counter()
                with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as executor:
                    outcomes = list(executor.map(measured, range(args.requests)))
                elapsed = time.perf_counter() - start
                after = proc_metrics(pid)
                admission_after = admission_stats()
                statuses = dict(collections.Counter(status for status, _ in outcomes))
                successful = sorted(duration for status, duration in outcomes if status == '200')
                all_latencies = sorted(duration for _, duration in outcomes)
                by_status = {status: sorted(duration for result, duration in outcomes if result == status) for status in statuses}
                with connection_lock:
                    connections_after = dict(connection_stats)
                result['runs'].append({
                    'concurrency': concurrency, 'requests': args.requests, 'duration_seconds': round(elapsed, 3),
                    'synchronized_first_wave': args.synchronize_first_wave,
                    'statuses': statuses, 'successful_requests_per_second': round(len(successful) / elapsed, 1),
                    'all_p50_ms': percentile(all_latencies, .50), 'all_p95_ms': percentile(all_latencies, .95),
                    'all_p99_ms': percentile(all_latencies, .99),
                    'by_status_latency_ms': {status: {'p50': percentile(values, .50), 'p95': percentile(values, .95),
                                                       'p99': percentile(values, .99)} for status, values in by_status.items()},
                    'connect_attempts': connections_after.get('attempts', 0) - connections_before.get('attempts', 0),
                    'connections_opened': connections_after.get('success', 0) - connections_before.get('success', 0),
                    'admission_rejections': ({key: admission_after[key] - admission_before[key] for key in admission_before}
                                             if admission_before is not None and admission_after is not None else None),
                    'successful_p50_ms': percentile(successful, .50), 'successful_p95_ms': percentile(successful, .95),
                    'successful_p99_ms': percentile(successful, .99), 'server_before': before, 'server_after': after,
                    'cgroup_before': cgroup_before, 'cgroup_after': cgroup_metrics(),
                })
                # ThreadPoolExecutor tears down workers after every wave, but
                # Python keeps these objects alive in our observation list.
                # Close them before the next wave or the benchmark itself
                # exhausts the server's bounded connection slots.
                for connection in connection_objects:
                    connection.close()
                connection_objects.clear()
            print(json.dumps(result, indent=2))
        finally:
            for connection in locals().get('connection_objects', []):
                connection.close()
            process.terminate()
            if isinstance(process, subprocess.Popen):
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            else:
                process.join(timeout=3)
                if process.is_alive():
                    process.kill()
                    process.join()


if __name__ == '__main__':
    main()
