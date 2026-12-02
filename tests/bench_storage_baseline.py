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
import time
import uuid

REPO = pathlib.Path(__file__).resolve().parents[1]


def python_server(socket_path, base):
    spec = importlib.util.spec_from_file_location('zawertun_storage', REPO / 'scripts/storage.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.BASE = pathlib.Path(base)
    # Fixtures are ordinary temporary directories, not ext4 loop mounts. This
    # override lives only in the child process and does not change source code.
    module.os.path.ismount = lambda path: True
    module.BoundedStorageServer(socket_path, module.StorageHandler).serve_forever()


class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, path):
        super().__init__('localhost', timeout=10)
        self.socket_path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(self.socket_path)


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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--requests', type=int, default=3000)
    parser.add_argument('--concurrency', type=int, nargs='+', default=[1, 4, 16])
    parser.add_argument('--server-command', nargs=argparse.REMAINDER, help='Last option: experimental server argv with {socket} and {base} placeholders')
    args = parser.parse_args()
    if not 1 <= args.requests <= 100000 or any(not 1 <= n <= 256 for n in args.concurrency):
        parser.error('requests must be 1..100000 and concurrency 1..256')
    if args.server_command is not None and (not args.server_command or not any('{socket}' in item for item in args.server_command)):
        parser.error('--server-command must reference {socket}')

    with tempfile.TemporaryDirectory(prefix='zh-storage-bench-') as tmp:
        base = pathlib.Path(tmp)
        identifiers = [str(uuid.uuid4()) for _ in range(300)]
        for project_id in identifiers:
            root = base / 'projects' / project_id
            root.mkdir(parents=True)
            (root / 'index.html').write_bytes(b'x' * 1024)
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

            def request(index):
                start = time.perf_counter()
                connection = UnixHTTP(socket_path)
                try:
                    connection.request('GET', f'/public/{identifiers[index % len(identifiers)]}/index.html')
                    response = connection.getresponse()
                    body = response.read()
                    status = str(response.status) if response.status != 200 or body == b'x' * 1024 else 'incorrect-body'
                except Exception as error:
                    status = f'client-{type(error).__name__}'
                finally:
                    connection.close()
                return status, (time.perf_counter() - start) * 1000

            for index in range(300):
                status, _ = request(index)
                if status != '200':
                    raise RuntimeError(f'warmup failed: {status}')
            result = {
                'implementation': implementation,
                'fixture': '300 temporary directories, 1 KiB file each, warm page cache, Unix HTTP socket; simulated mount status',
                'limitations': ['microbenchmark only', 'client and server share one machine', 'no Caddy, database, Docker, ext4 loop mounts or real disk workload'],
                'python': os.sys.version,
                'os': os.uname().sysname + ' ' + os.uname().release,
                'cpu_model': next((line.split(':', 1)[1].strip() for line in pathlib.Path('/proc/cpuinfo').read_text().splitlines() if line.startswith('model name')), 'unknown'),
                'clock_ticks_per_second': os.sysconf('SC_CLK_TCK'),
                'runs': [],
            }
            for concurrency in args.concurrency:
                before = proc_metrics(pid)
                start = time.perf_counter()
                with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as executor:
                    outcomes = list(executor.map(request, range(args.requests)))
                elapsed = time.perf_counter() - start
                after = proc_metrics(pid)
                statuses = dict(collections.Counter(status for status, _ in outcomes))
                successful = sorted(duration for status, duration in outcomes if status == '200')
                result['runs'].append({
                    'concurrency': concurrency, 'requests': args.requests, 'duration_seconds': round(elapsed, 3),
                    'statuses': statuses, 'successful_requests_per_second': round(len(successful) / elapsed, 1),
                    'successful_p50_ms': percentile(successful, .50), 'successful_p95_ms': percentile(successful, .95),
                    'successful_p99_ms': percentile(successful, .99), 'server_before': before, 'server_after': after,
                })
            print(json.dumps(result, indent=2))
        finally:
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
