"""Offline regression checks for the optional, separately run KVM service lab."""
import importlib.util
from pathlib import Path
import struct
import unittest
from unittest.mock import patch
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
LAB = ROOT / 'tests/reboot-vm'
spec = importlib.util.spec_from_file_location('guest_services', LAB / 'services.py')
services = importlib.util.module_from_spec(spec)
spec.loader.exec_module(services)


class ServiceRebootTest(unittest.TestCase):
    def test_locked_images_follow_production_references(self):
        names = []
        for line in (LAB / 'services.lock').read_text().splitlines():
            name, tag, parent, image = line.split()
            names.append(name)
            for digest in (parent, image):
                self.assertRegex(digest, '^[a-f0-9]{64}$')
            template = ROOT / ('docker/php/Dockerfile' if name == 'php' else 'docker-compose.yml')
            self.assertIn(f'{name}:{tag}@sha256:{parent}', template.read_text())
        self.assertCountEqual(names, services.LIMITS.keys())

    def test_matching_fastcgi_body_requires_clean_end(self):
        project = str(uuid4())
        head = services.record(6, b'Content-type: text/plain\r\n\r\nfpm-fcgi:')
        response = head + services.record(6, project.encode())
        end = services.record(3, bytes(8))
        with patch.object(services, 'docker', return_value=response + end):
            services.verify_fpm('test', project)
        for reply in (response, response + end + end, response + services.record(3, bytes([1]) + bytes(7)),
                      services.record(7, b'error') + response + end, response + end[:-1],
                      head + services.record(6, str(uuid4()).encode()) + end):
            with self.subTest(length=len(reply)), patch.object(services, 'docker', return_value=reply):
                with self.assertRaises((AssertionError, struct.error)):
                    services.verify_fpm('test', project)

    def test_restore_cannot_reseed_a_database_or_swap_owners(self):
        a, b, x, y = [str(uuid4()) for _ in range(4)]
        data = dict(phase='recovered', bindings={a: x, b: y})
        for name in ('postgres', 'mariadb'):
            for rows in ('', f'{a}:{x}', f'{a}:{y}\n{b}:{x}', f'{a}:{x}\n{a}:{x}'):
                with patch.object(services, 'query', return_value=rows) as query:
                    with self.assertRaises(AssertionError):
                        services.verify_sql(name, 'test', data)
                    query.assert_called_once()
                    self.assertTrue(query.call_args.args[-1].startswith('SELECT '))

    def test_refuse_to_run_on_host(self):
        with patch.object(services.os, 'geteuid', return_value=1000), patch.object(services, 'docker') as docker:
            with self.assertRaises(SystemExit):
                services.verify_services({}, None)
            docker.assert_not_called()
