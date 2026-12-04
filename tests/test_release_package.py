import copy
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location('release_package', Path(__file__).parents[1] / 'scripts/release-package.py')
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


class ReleasePackageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.repo = self.root / 'repo'
        self.repo.mkdir()
        self.git('init', '-q')
        self.git('config', 'user.name', 'Release Test')
        self.git('config', 'user.email', 'release@example.invalid')
        self.write('README.md', b'public readme\n')
        self.write('apps/backend/src/main.ts', b'export const version=1;\n')
        self.write('scripts/start.sh', b'#!/bin/sh\nexit 0\n', 0o755)
        self.write('.env.example', b'EXAMPLE=placeholder\n')
        for path in ['.env', '.env.production', 'apps/backend/.env.school',
                     'apps/backend/secret.env', 'apps/backend/.ENV',
                     'data/private.txt', 'backups/backup.txt', 'node_modules/private.txt',
                     'rust/target/private.txt', 'cache/private.txt', 'versions/private.txt',
                     'tests/private.txt', 'apps/backend/test/private.txt', '.github/private.txt']:
            self.write(path, b'NEVER_PACKAGE_TEST_SENTINEL\n')
        self.commit = self.commit_files()
        self.archive = self.root / 'release.tar.gz'

    def git(self, *args):
        return subprocess.check_output(['git', '-C', str(self.repo), *args], stderr=subprocess.DEVNULL).decode().strip()

    def write(self, name, data, mode=0o644):
        path = self.repo / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        path.chmod(mode)

    def commit_files(self):
        self.git('add', '-A')
        self.git('commit', '-qm', 'Fixture')
        return self.git('rev-parse', 'HEAD')

    def create(self):
        return release.create(self.repo, self.commit, self.archive)

    def members(self):
        with tarfile.open(self.archive, 'r:gz') as archive:
            return [(copy.copy(member), archive.extractfile(member).read()) for member in archive]

    def modified(self, entries, filename='modified.tar.gz'):
        output = self.root / filename
        with output.open('wb') as target:
            with gzip.GzipFile(filename='', mode='wb', fileobj=target, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w|', format=tarfile.USTAR_FORMAT) as archive:
                    for member, data in entries:
                        archive.addfile(member, io.BytesIO(data) if member.isreg() else None)
        return output

    def test_create_is_deterministic_from_commit_and_excludes_state(self):
        self.write('README.md', b'uncommitted working copy content\n')
        self.write('apps/untracked.txt', b'UNTRACKED\n')
        result = self.create()
        second = self.root / 'second.tar.gz'
        self.assertEqual(result, release.create(self.repo, self.commit, second))
        self.assertEqual(self.archive.read_bytes(), second.read_bytes())
        entries = self.members()
        self.assertEqual([member.name for member, _ in entries], [
            'RELEASE.json', '.env.example', 'README.md', 'apps/backend/src/main.ts', 'scripts/start.sh'])
        self.assertNotIn(b'NEVER_PACKAGE_TEST_SENTINEL', gzip.decompress(self.archive.read_bytes()))
        self.assertNotIn(b'working copy', gzip.decompress(self.archive.read_bytes()))
        manifest = json.loads(entries[0][1])
        self.assertEqual(manifest['commit'], self.commit)
        self.assertEqual(manifest['files'][-1]['mode'], 0o755)
        self.assertEqual(result['archive_sha256'], hashlib.sha256(self.archive.read_bytes()).hexdigest())
        self.assertEqual(result['files'], 4)
        self.assertEqual(release.verify(self.archive, self.commit), result)
        self.assertEqual(release.verify(self.archive, self.commit, result['archive_sha256']), result)
        with self.assertRaises(release.ReleaseError):
            release.verify(self.archive, self.commit, '0' * 64)

    def test_ref_resolution_and_existing_output_are_fail_closed(self):
        result = release.create(self.repo, 'HEAD', self.archive)
        self.assertEqual(result['commit'], self.commit)
        with self.assertRaises(release.ReleaseError):
            release.create(self.repo, '--help', self.root / 'bad.tar.gz')
        before = self.archive.read_bytes()
        with self.assertRaises(release.ReleaseError):
            self.create()
        self.assertEqual(before, self.archive.read_bytes())
        with self.assertRaises(release.ReleaseError):
            release.verify(self.archive, 'f' * 40)
        with self.assertRaises(release.ReleaseError):
            release.verify(self.archive, 'HEAD')

    def test_create_rejects_tracked_symlinks_and_submodules(self):
        (self.repo / 'apps/link').symlink_to('../README.md')
        self.commit = self.commit_files()
        with self.assertRaises(release.ReleaseError):
            self.create()
        (self.repo / 'apps/link').unlink()
        self.commit = self.commit_files()
        self.git('update-index', '--add', '--cacheinfo', '160000,' + self.commit + ',apps/module')
        self.git('commit', '-qm', 'Submodule fixture')
        self.commit = self.git('rev-parse', 'HEAD')
        with self.assertRaises(release.ReleaseError):
            self.create()
        self.assertFalse(self.archive.exists())
        self.assertEqual(list(self.root.glob('.release-partial-*')), [])

    def test_rejects_corruption_truncation_and_trailing_gzip_or_tar(self):
        self.create()
        original = self.archive.read_bytes()
        for index, content in enumerate([
                original[:-5], original + b'trailing', original + gzip.compress(b''),
                gzip.compress(gzip.decompress(original) + b'not tar padding')]):
            path = self.root / f'bad-{index}.tar.gz'
            path.write_bytes(content)
            with self.assertRaises(release.ReleaseError):
                release.verify(path)
        corrupted = bytearray(original)
        corrupted[-6] ^= 0x80
        path = self.root / 'corrupted.tar.gz'
        path.write_bytes(corrupted)
        with self.assertRaises(release.ReleaseError):
            release.verify(path)

    def test_rejects_tampered_file_missing_extra_and_duplicate_entries(self):
        self.create()
        entries = self.members()
        tampered = copy.deepcopy(entries)
        member, data = tampered[-1]
        tampered[-1] = (member, bytes([data[0] ^ 1]) + data[1:])
        for index, variant in enumerate([tampered, entries[:-1], entries + [entries[-1]], entries[:2] + [entries[1]] + entries[2:]]):
            with self.assertRaises(release.ReleaseError):
                release.verify(self.modified(variant, f'bad-entry-{index}.tar.gz'))

    def test_rejects_symlink_hardlink_and_special_tar_entries(self):
        self.create()
        entries = self.members()
        for kind in [tarfile.SYMTYPE, tarfile.LNKTYPE, tarfile.CHRTYPE, tarfile.FIFOTYPE, tarfile.DIRTYPE]:
            variant = copy.deepcopy(entries)
            member, _ = variant[1]
            member.type = kind
            member.linkname = 'README.md' if kind in {tarfile.SYMTYPE, tarfile.LNKTYPE} else ''
            member.size = 0
            variant[1] = (member, b'')
            with self.assertRaises(release.ReleaseError):
                release.verify(self.modified(variant))

    def test_rejects_unsafe_paths_credentials_and_noncanonical_owners_modes(self):
        self.create()
        for path in ['../escape', '/absolute', 'apps/../escape', 'apps//escape',
                     'apps/a\\b', 'apps/line\nbreak', '.env', '.env.production',
                     'apps/backend/.env.local', 'data/file', 'rust/target/file']:
            entries = self.members()
            manifest = json.loads(entries[0][1])
            manifest['files'][0]['path'] = path
            payload = json.dumps(manifest).encode()
            entries[0][0].size = len(payload)
            entries[0] = (entries[0][0], payload)
            with self.assertRaises(release.ReleaseError, msg=path):
                release.verify(self.modified(entries))
        for attribute, value in [('uid', 1), ('gid', 1), ('uname', 'root'), ('mtime', 1), ('mode', 0o4755)]:
            entries = self.members()
            setattr(entries[-1][0], attribute, value)
            with self.assertRaises(release.ReleaseError, msg=attribute):
                release.verify(self.modified(entries))

    def test_manifest_duplicate_keys_format_and_limits_are_rejected(self):
        self.create()
        entries = self.members()
        manifest = json.loads(entries[0][1])
        variants = [
            b'{"format":1,"format":1,"commit":"' + self.commit.encode() + b'","files":[]}',
            json.dumps({**manifest, 'format': True}).encode(),
            json.dumps({**manifest, 'extra': 1}).encode(),
            json.dumps({**manifest, 'files': []}).encode(),
        ]
        for payload in variants:
            variant = self.members()
            variant[0][0].size = len(payload)
            variant[0] = (variant[0][0], payload)
            with self.assertRaises(release.ReleaseError):
                release.verify(self.modified(variant))
        with patch.object(release, 'MAX_FILE', 1), self.assertRaises(release.ReleaseError):
            release.verify(self.archive)
        with patch.object(release, 'MAX_TOTAL', 1), self.assertRaises(release.ReleaseError):
            release.verify(self.archive)
        with patch.object(release, 'MAX_FILES', 1), self.assertRaises(release.ReleaseError):
            release.verify(self.archive)
        with patch.object(release, 'MAX_ARCHIVE', 1024), self.assertRaises(release.ReleaseError):
            release.verify(self.archive)

    def test_create_limits_and_pax_metadata_are_rejected(self):
        for limit in ['MAX_FILE', 'MAX_TOTAL', 'MAX_FILES']:
            with patch.object(release, limit, 1), self.assertRaises(release.ReleaseError):
                self.create()
            self.assertFalse(self.archive.exists())
            self.assertEqual(list(self.root.glob('.release-partial-*')), [])
        self.create()
        entries = self.members()
        entries[0][0].pax_headers = {'comment': 'unapproved metadata'}
        target = self.root / 'pax.tar.gz'
        with target.open('wb') as output:
            with gzip.GzipFile(filename='', mode='wb', fileobj=output, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode='w|', format=tarfile.PAX_FORMAT) as archive:
                    for member, data in entries:
                        archive.addfile(member, io.BytesIO(data))
        with self.assertRaises(release.ReleaseError):
            release.verify(target)

    def test_extended_headers_are_rejected_before_declared_body_is_read(self):
        path = self.root / 'header-only.tar.gz'
        path.write_bytes(b'fixture')
        for kind in [tarfile.XHDTYPE, tarfile.XGLTYPE, tarfile.GNUTYPE_LONGNAME,
                     tarfile.GNUTYPE_LONGLINK, tarfile.GNUTYPE_SPARSE]:
            member = release.info('unapproved-extension', 64 * 1024**2, 0o644)
            member.type = kind
            header = member.tobuf(format=tarfile.USTAR_FORMAT)

            class HeaderOnly:
                def __init__(self):
                    self.calls = []

                def read(self, size):
                    self.calls.append(size)
                    if len(self.calls) != 1 or size != 512:
                        raise AssertionError('The untrusted extension body must never be read')
                    return header

            reader = HeaderOnly()
            with patch.object(release, 'GzipReader', return_value=reader):
                with self.assertRaisesRegex(release.ReleaseError, 'Noncanonical archive metadata or entry type'):
                    release.verify(path)
            self.assertEqual(reader.calls, [512])
            # Also test the actual gzip reader: no body exists and the declared
            # huge extension must be refused as an entry, not read to EOF first.
            path.write_bytes(gzip.compress(header))
            with self.assertRaisesRegex(release.ReleaseError, 'Noncanonical archive metadata or entry type'):
                release.verify(path)

    def test_repo_selection_ignores_inherited_git_selectors_and_config(self):
        other = self.root / 'other'
        other.mkdir()
        for args in [('init', '-q'), ('config', 'user.name', 'Other'),
                     ('config', 'user.email', 'other@example.invalid')]:
            subprocess.run(['git', '-C', str(other), *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        (other / 'README.md').write_text('WRONG_REPOSITORY_SENTINEL')
        for args in [('add', '-A'), ('commit', '-qm', 'Other source')]:
            subprocess.run(['git', '-C', str(other), *args], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        trace = self.root / 'unexpected-git-trace'
        index = self.root / 'unexpected-git-index'
        environment = {
            'GIT_DIR': str(other / '.git'), 'GIT_WORK_TREE': str(other),
            'GIT_COMMON_DIR': str(other / '.git'),
            'GIT_OBJECT_DIRECTORY': str(other / '.git' / 'objects'),
            'GIT_ALTERNATE_OBJECT_DIRECTORIES': str(self.root / 'missing-objects'),
            'GIT_INDEX_FILE': str(index), 'GIT_NAMESPACE': 'foreign',
            'GIT_CONFIG_COUNT': '1', 'GIT_CONFIG_KEY_0': 'core.bare',
            'GIT_CONFIG_VALUE_0': 'true', 'GIT_CONFIG_PARAMETERS': "'core.bare=true'",
            'GIT_CONFIG_GLOBAL': str(self.root / 'missing-config'),
            'GIT_CONFIG_SYSTEM': str(self.root / 'missing-system-config'),
            'GIT_SHALLOW_FILE': str(self.root / 'missing-shallow'), 'GIT_TRACE': str(trace),
        }
        with patch.dict(os.environ, environment):
            result = release.create(self.repo, 'HEAD', self.archive)
        self.assertEqual(result['commit'], self.commit)
        self.assertNotIn(b'WRONG_REPOSITORY_SENTINEL', gzip.decompress(self.archive.read_bytes()))
        self.assertFalse(trace.exists())
        self.assertFalse(index.exists())

    def test_file_padding_and_both_tar_terminators_are_required(self):
        self.create()
        original = gzip.decompress(self.archive.read_bytes())
        entries = self.members()
        manifest = entries[0][0]
        self.assertNotEqual(manifest.size % 512, 0)
        changed = bytearray(original)
        changed[512 + manifest.size] = ord('X')
        last = entries[-1][0]
        end = last.offset_data + ((last.size + 511) // 512) * 512
        for index, content in enumerate([bytes(changed), original[:end + 512], original + bytes(10241)]):
            target = self.root / f'bad-padding-{index}.tar.gz'
            target.write_bytes(gzip.compress(content))
            with self.assertRaises(release.ReleaseError):
                release.verify(target)

    def test_verify_rejects_archive_symlink_and_cli_reports_only_provenance(self):
        self.create()
        link = self.root / 'link.tar.gz'
        link.symlink_to(self.archive)
        with self.assertRaises(OSError):
            release.verify(link)
        result = subprocess.run([os.sys.executable, str(Path(release.__file__)), 'verify', str(self.archive),
                                 '--expected-commit', self.commit], capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(result.stdout)['commit'], self.commit)
        self.assertNotIn('public readme', result.stdout)
        self.assertEqual(result.stderr, '')


if __name__ == '__main__':
    unittest.main()
