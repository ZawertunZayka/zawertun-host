"""Root-only durable intent fence, not a resizer or migration finalizer.

No image operations and no clear/delete API. Caller must separately establish
quiescence; locks serialize intent only. Any pending/temporary file requires
explicit operator investigation after an interruption.
"""
import fcntl
import json
import os
import pathlib
import re
import stat
import uuid

PENDING = '.account-migration.pending'
TEMPORARY = '.account-quota.next'
MAX_BYTES = 8192
PHASES = ('copying', 'verified', 'publishing', 'published')
ROLLBACK_PHASES = ('rolling_back', 'rolled_back')
KEYS = {'format', 'transaction', 'owner', 'old_generation', 'new_generation',
        'source_mib', 'target_mib', 'source_sha256', 'source_manifest_sha256', 'candidate_sha256', 'phase', 'aborted'}


def identity(value):
    if not isinstance(value, str) or str(uuid.UUID(value)) != value or not uuid.UUID(value).int:
        raise ValueError('Invalid journal identity')


def validate(data):
    if not isinstance(data, dict) or set(data) != KEYS or data['format'] != 'account-quota-copy-v1':
        raise ValueError('Unknown quota journal format')
    for key in ('transaction', 'owner', 'old_generation', 'new_generation'):
        identity(data[key])
    if data['old_generation'] == data['new_generation']:
        raise ValueError('Replacement generation must change')
    if any(type(data[key]) is not int for key in ('source_mib', 'target_mib')) or not 64 <= data['target_mib'] < data['source_mib'] <= 122880:
        raise ValueError('Invalid shrinking quota')
    if data['phase'] not in PHASES + ROLLBACK_PHASES or type(data['aborted']) is not bool or data['aborted'] and data['phase'] not in PHASES[:2]:
        raise ValueError('Invalid journal phase')
    for key in ('source_sha256', 'source_manifest_sha256', 'candidate_sha256'):
        value = data[key]
        if key == 'candidate_sha256' and data['phase'] == 'copying':
            if value is not None:
                raise ValueError('Copying does not attest a verified candidate')
            continue
        if not isinstance(value, str) or not re.fullmatch('[a-f0-9]{64}', value):
            raise ValueError('Invalid journal fingerprint')
    return data


def unique_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('Duplicate journal field')
        result[key] = value
    return result


def private_file(info):
    if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600:
        raise ValueError('Untrusted journal file')


class QuotaJournal:
    def __init__(self, base):
        self.base = pathlib.Path(base)
        if not self.base.is_absolute() or self.base.resolve() != self.base:
            raise ValueError('Canonical journal root required')
        self.fd = None
        self.locks = []

    def __enter__(self):
        if self.fd is not None:
            raise ValueError('Journal context is already held')
        if os.geteuid() != 0:
            raise PermissionError('Root journal authority required')
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
        descriptor = os.open('/', flags)
        try:
            parts = self.base.parts[1:]
            for index, part in enumerate(parts):
                child = os.open(part, flags, dir_fd=descriptor)
                os.close(descriptor)
                descriptor = child
                info = os.fstat(descriptor)
                sticky_ancestor = index < len(parts) - 1 and info.st_mode & stat.S_ISVTX
                if info.st_uid != 0 or info.st_mode & 0o022 and not sticky_ancestor:
                    raise ValueError('Unprotected journal root')
            self.fd = descriptor
            descriptor = None
            self._lock('.storage-service.lock', self.fd)
            meta = os.open('account-meta', flags, dir_fd=self.fd)
            try:
                info = os.fstat(meta)
                if info.st_uid != 0 or info.st_mode & 0o022:
                    raise ValueError('Unprotected metadata directory')
                self._lock('.writer.lock', meta)
            finally:
                os.close(meta)
            return self
        except BaseException:
            self.__exit__(None, None, None)
            raise
        finally:
            if descriptor is not None:
                os.close(descriptor)

    def __exit__(self, *unused):
        for descriptor in reversed(self.locks):
            os.close(descriptor)
        self.locks = []
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None

    def _lock(self, name, parent):
        descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
        try:
            private_file(os.fstat(descriptor))
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException:
            os.close(descriptor)
            raise
        self.locks.append(descriptor)

    def _held(self):
        if os.geteuid() != 0 or self.fd is None or len(self.locks) != 2:
            raise PermissionError('Held root journal context required')

    def _no_temporary(self):
        try:
            os.stat(TEMPORARY, dir_fd=self.fd, follow_symlinks=False)
        except FileNotFoundError:
            return
        raise ValueError('Interrupted quota journal publication requires investigation')

    def read(self):
        return validate(self._read_document(MAX_BYTES))

    def _read_document(self, maximum):
        self._held()
        self._no_temporary()
        descriptor = os.open(PENDING, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=self.fd)
        try:
            info = os.fstat(descriptor)
            private_file(info)
            if info.st_size > maximum:
                raise ValueError('Oversized quota journal')
            with os.fdopen(descriptor, 'rb', closefd=False) as stream:
                raw = stream.read(maximum + 1)
            if len(raw) > maximum:
                raise ValueError('Oversized quota journal')
            return json.loads(raw, object_pairs_hook=unique_pairs)
        finally:
            os.close(descriptor)

    def _write(self, name, data):
        self._write_document(name, validate(data), MAX_BYTES)

    def _write_document(self, name, data, maximum):
        self._held()
        raw = json.dumps(data, separators=(',', ':'), sort_keys=True).encode('ascii')
        if len(raw) > maximum:
            raise ValueError('Oversized quota journal')
        descriptor = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=self.fd)
        # Never unlink incomplete intent or temporary files on failure.
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, 'wb', closefd=False) as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(descriptor)
        finally:
            os.close(descriptor)
        os.fsync(self.fd)

    def begin(self, data):
        self._held()
        self._no_temporary()
        validate(data)
        if data.get('phase') != 'copying' or data.get('aborted') is not False:
            raise ValueError('New journal must start copying')
        self._write(PENDING, data)

    def transition(self, transaction, expected_phase, expected_generation, next_phase, *, candidate_sha256=None, abort=False):
        if type(abort) is not bool or abort and candidate_sha256 is not None:
            raise ValueError('Invalid abort request')
        data = self.read()
        if data['transaction'] != transaction or data['phase'] != expected_phase or data['old_generation'] != expected_generation or data['aborted']:
            raise ValueError('Stale quota journal transition')
        if abort:
            if data['phase'] not in PHASES[:2] or next_phase != data['phase']:
                raise ValueError('Publication cannot be automatically aborted')
            data['aborted'] = True
        else:
            index = PHASES.index(data['phase'])
            if index + 1 >= len(PHASES) or PHASES[index + 1] != next_phase:
                raise ValueError('Non-monotonic quota journal transition')
            data['phase'] = next_phase
            if expected_phase == 'copying':
                data['candidate_sha256'] = candidate_sha256
            elif candidate_sha256 is not None:
                raise ValueError('Verified fingerprint is immutable')
        self._write(TEMPORARY, data)
        os.replace(TEMPORARY, PENDING, src_dir_fd=self.fd, dst_dir_fd=self.fd)
        os.fsync(self.fd)
        return data

    def begin_rollback(self, transaction, expected_phase, expected_generation):
        data = self.read()
        if data['transaction'] != transaction or data['phase'] != expected_phase or data['old_generation'] != expected_generation or data['aborted'] or expected_phase not in ('publishing', 'published'):
            raise ValueError('Stale or forbidden rollback intent')
        data['phase'] = 'rolling_back'
        self._write(TEMPORARY, data)
        os.replace(TEMPORARY, PENDING, src_dir_fd=self.fd, dst_dir_fd=self.fd)
        os.fsync(self.fd)
        return data

    def finish_rollback(self, transaction, expected_generation):
        data = self.read()
        if data['transaction'] != transaction or data['old_generation'] != expected_generation or data['phase'] != 'rolling_back' or data['aborted']:
            raise ValueError('Stale rollback completion')
        data['phase'] = 'rolled_back'
        self._write(TEMPORARY, data)
        os.replace(TEMPORARY, PENDING, src_dir_fd=self.fd, dst_dir_fd=self.fd)
        os.fsync(self.fd)
        return data


class BatchJournal(QuotaJournal):
    """One durable fence for all participating pools, with per-owner CAS.

    The caller supplies the complete ordered list before copying. The existing
    single-owner reader rejects the envelope. Each change replaces the entire
    bounded envelope while holding the same service and writer locks.
    """
    LIMIT = 512 * 1024

    def __init__(self, base, batch_id, owner):
        super().__init__(base)
        identity(batch_id)
        identity(owner)
        self.batch_id = batch_id
        self.owner = owner

    def _check(self, document):
        if (not isinstance(document, dict) or set(document) != {'format', 'batch', 'records'}
                or document['format'] != 'account-quota-batch-v1' or document['batch'] != self.batch_id):
            raise ValueError('Unexpected quota batch')
        records = document['records']
        if not isinstance(records, list) or not 1 <= len(records) <= 512:
            raise ValueError('Invalid quota batch size')
        owners, transactions, targets = set(), {self.batch_id}, set()
        for record in records:
            validate(record)
            if record['owner'] in owners or record['transaction'] in transactions:
                raise ValueError('Duplicate quota batch identity')
            owners.add(record['owner'])
            transactions.add(record['transaction'])
            targets.add(record['target_mib'])
        if self.owner not in owners or len(targets) != 1:
            raise ValueError('Unknown owner or mixed batch targets')
        phases = [row['phase'] for row in records]
        if 'copying' in phases or any(row['aborted'] for row in records):
            if any(phase not in PHASES[:2] for phase in phases):
                raise ValueError('Unverified quota batch')
        if 'publishing' in phases and 'rolled_back' in phases:
            raise ValueError('Conflicting publication and rollback')
        if phases.count('publishing') + phases.count('rolling_back') > 1:
            raise ValueError('Finish interrupted owner first')
        return document

    def begin(self, data):
        raise ValueError('Use begin_batch with the full pool inventory')

    def begin_batch(self, records):
        self._held()
        self._no_temporary()
        document = self._check({'format': 'account-quota-batch-v1', 'batch': self.batch_id, 'records': records})
        if any(row['phase'] != 'copying' or row['aborted'] for row in records):
            raise ValueError('Batch must begin before copying')
        self._write_document(PENDING, document, self.LIMIT)

    def read_batch(self):
        return self._check(self._read_document(self.LIMIT))['records']

    def read(self):
        return next(row for row in self.read_batch() if row['owner'] == self.owner)

    def _write(self, name, data):
        if name != TEMPORARY or data['owner'] != self.owner:
            raise ValueError('Unexpected batch replacement')
        records = self.read_batch()
        if data['phase'] not in ROLLBACK_PHASES and any(
                row['phase'] in ROLLBACK_PHASES or row['aborted'] for row in records):
            raise ValueError('Batch rollback or abort is irreversible')
        updated = [data if row['owner'] == self.owner else row for row in records]
        document = self._check({'format': 'account-quota-batch-v1', 'batch': self.batch_id, 'records': updated})
        self._write_document(name, document, self.LIMIT)

    def begin_rollback(self, transaction, expected_phase, expected_generation):
        """Once config activation starts, restore both files before reversing images."""
        self._held()
        prefix = '.quota-config-' + self.batch_id
        receipts = {}
        for suffix in ('.begin', '.applied', '.reverse', '.restored', '.interrupted'):
            try:
                file = os.open(prefix + suffix, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=self.fd)
            except FileNotFoundError:
                continue
            with os.fdopen(file, 'rb') as stream:
                private_file(os.fstat(file))
                value = stream.read(65)
                if not re.fullmatch(b'[0-9a-f]{64}', value):
                    raise ValueError('Invalid quota configuration receipt')
                receipts[suffix] = value
                os.fsync(file)
        if receipts:
            if (not {'.begin', '.reverse', '.restored'} <= receipts.keys()
                    or ('.applied' in receipts) == ('.interrupted' in receipts)
                    or len(set(receipts.values())) != 1):
                raise ValueError('Restore quota configuration before image rollback')
            os.fsync(self.fd)
        return super().begin_rollback(transaction, expected_phase, expected_generation)
