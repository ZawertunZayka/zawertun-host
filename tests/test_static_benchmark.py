"""Safety and fixture checks for the local static benchmark harness."""
import json
import pathlib
import subprocess
import sys
import unittest

REPO = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = REPO / 'tests' / 'bench_storage_baseline.py'


class StaticBenchmarkTest(unittest.TestCase):
    def test_synthetic_fixture_reports_path_isolation_and_hardlink_difference(self):
        proc = subprocess.run([sys.executable, str(SCRIPT), '--requests', '12', '--concurrency', '1', '4',
                               '--synchronize-first-wave'], capture_output=True, text=True, timeout=30, check=True)
        report = json.loads(proc.stdout)
        self.assertIn('not authenticated users', ' '.join(report['limitations']))
        self.assertEqual(len(report['runs']), 2)
        self.assertEqual(report['runs'][0]['statuses'], {'200': 12})
        for item in report['runs']:
            self.assertTrue(item['synchronized_first_wave'])
            self.assertEqual(sum(item['statuses'].values()), 12)
            self.assertIsNotNone(item['all_p95_ms'])
            self.assertIsNotNone(item['all_p99_ms'])
            self.assertEqual(item['connect_attempts'], 12)
            self.assertEqual(item['connections_opened'], 12)
            self.assertIn('200', item['by_status_latency_ms'])
        for name in ('encoded_traversal', 'symlink', 'unknown_project'):
            self.assertEqual(report['path_isolation'][name], {'status': 404, 'sentinel_exposed': False})
        self.assertEqual(report['path_isolation']['head']['status'], 200)
        # Record the observed hardlink policy; supporting a future security fix
        # must not require keeping the Python implementation vulnerable.
        hardlink = report['path_isolation']['hardlink_same_filesystem']
        self.assertIn(hardlink['status'], (200, 404))
        self.assertEqual(hardlink['sentinel_exposed'], hardlink['status'] == 200)

    def test_invalid_load_or_missing_socket_is_rejected(self):
        for args in (['--requests', '0'], ['--concurrency', '513'], ['--server-command', 'true']):
            proc = subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, timeout=10)
            self.assertNotEqual(proc.returncode, 0)


if __name__ == '__main__':
    unittest.main()
