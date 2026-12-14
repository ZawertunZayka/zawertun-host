import runpy
import ssl
import unittest
from pathlib import Path

check = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/check-edge-tls.py'))


class EdgeTlsTest(unittest.TestCase):
    def test_expiry_and_exact_wildcard(self):
        stamp = 'Feb 19 13:12:21 2027 GMT'
        expiry = ssl.cert_time_to_seconds(stamp)
        cert = {'notAfter': stamp, 'subjectAltName': [('DNS', '*.example.test')]}
        self.assertEqual(check['remaining'](cert, 'example.test', expiry - 14 * 86400), 14)
        with self.assertRaises(ValueError):
            check['remaining'](cert, 'example.test', expiry - 14 * 86400 + 1)
        with self.assertRaises(ValueError):
            check['remaining'](cert, 'other.test', expiry - 30 * 86400)

    def test_invalid_domain(self):
        for host in ('', 'localhost', 'example.test:443', 'www/other.test', '*.example.test'):
            with self.assertRaises(SystemExit):
                check['main'](host)
