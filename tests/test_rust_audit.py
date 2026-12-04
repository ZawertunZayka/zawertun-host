import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('rust_audit', Path(__file__).resolve().parents[1] / 'scripts/audit-rust-lock.py')
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class RustAuditTest(unittest.TestCase):
    def run_check(self, tree, response, active_only=False):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            lock = root / 'Cargo.lock'
            lock.write_text('[[package]]\nname="fixture"\nversion="1.0.0"\nsource="registry+https://github.com/rust-lang/crates.io-index"\n')
            (root / 'tree.txt').write_text(tree)
            output = root / 'report.json'
            args = ['audit', '--lock', str(lock), '--output', str(output), '--resolved-tree', str(root / 'tree.txt')]
            if active_only:
                args.append('--active-only')
            with patch.object(sys, 'argv', args), patch.object(audit.urllib.request, 'urlopen', return_value=io.BytesIO(json.dumps(response).encode())), contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                code = audit.main()
            return code, json.loads(output.read_text()) if output.exists() else None

    def test_inactive_advisory_remains_visible_and_strict_default_fails(self):
        code, result = self.run_check('other v2.0.0\n', {'results': [{'vulns': [{'id': 'FIXTURE-1'}]}]})
        self.assertEqual(code, 1)
        self.assertEqual(len(result['findings']), 1)
        self.assertFalse(result['findings'][0]['present_in_resolved_tree'])
        self.assertEqual(result['active_affected_versions'], 0)

    def test_explicit_active_policy_still_fails_for_resolved_vulnerability(self):
        response = {'results': [{'vulns': [{'id': 'FIXTURE-1'}]}]}
        self.assertEqual(self.run_check('fixture v1.0.0\n', response, True)[0], 1)
        code, result = self.run_check('other v2.0.0\n', response, True)
        self.assertEqual(code, 0)
        self.assertEqual(result['findings'][0]['advisories'], ['FIXTURE-1'])

    def test_incomplete_response_or_invalid_tree_cannot_report_success(self):
        self.assertEqual(self.run_check('fixture v1.0.0\n', {'results': []})[0], 2)
        self.assertEqual(self.run_check('fixture v1.0.0\n', {'results': [{'error': 'lookup failed'}]})[0], 2)
        code, result = self.run_check('', {'results': [{}]}, True)
        self.assertEqual(code, 2)
        self.assertIsNone(result)
