"""Fenced offline publication of an independently verified account image copy.

Not a migration CLI: no resize, unmount, service/config/DB changes or fence
clearing. Explicit rollback restores files only; DB/config reconciliation is
still required before any future finalizer. Owns backup→journal locks; verified hashes are checked
again against files. Published still means fenced, not safe to start consumers.
"""
import ctypes
import hashlib
import json
import os
import pathlib
import stat
import subprocess
from account_quota_journal import BatchJournal, QuotaJournal, identity, private_file, unique_pairs
from assess_account_quota import existing_lock, require_static_offline
from migrate_shared_account import require_offline

MIB = 1024**2
MAX_MANIFEST = 65536


def rename_noreplace(parent, source, destination, *, target=None):
    if target is None:
        target = parent
    libc = ctypes.CDLL(None, use_errno=True)
    function = libc.renameat2
    function.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    function.restype = ctypes.c_int
    if function(parent, os.fsencode(source), target, os.fsencode(destination), 1):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    if target != parent:
        os.fsync(target)
    os.fsync(parent)


def manifest(raw, record):
    if len(raw) > MAX_MANIFEST:
        raise ValueError('Oversized account manifest')
    data = json.loads(raw, object_pairs_hook=unique_pairs)
    if not isinstance(data, dict) or set(data) != {'owner', 'generation', 'quota_mib', 'state', 'projects'}:
        raise ValueError('Unknown account manifest')
    identity(data['owner'])
    identity(data['generation'])
    if data['owner'] != record['owner'] or data['state'] != 'ready' or type(data['quota_mib']) is not int:
        raise ValueError('Account manifest identity mismatch')
    projects = data['projects']
    if not isinstance(projects, dict) or len(projects) > 100:
        raise ValueError('Invalid account bindings')
    for project, binding in projects.items():
        identity(project)
        if not isinstance(binding, dict) or set(binding) != {'uid', 'state'} or binding['state'] != 'ready' or type(binding['uid']) is not int or not (binding['uid'] == 1000 or 20000 <= binding['uid'] <= 89999):
            raise ValueError('Invalid ready account binding')
    return data


class Publication:
    def __init__(self, base, *, batch=None):
        self.batch = batch
        self.base = pathlib.Path(base)
        self.journal = None
        self.images = self.meta = None
        self.backup = None

    def __enter__(self):
        if self.journal is not None:
            raise ValueError('Publication context already held')
        self.backup = existing_lock(pathlib.Path('/run/zawertun-backup.lock'))
        self.backup.__enter__()
        try:
            self.journal = (QuotaJournal(self.base) if self.batch is None
                            else BatchJournal(self.base, *self.batch))
            self.journal.__enter__()
            # Backup traps may restart consumers; check only after owning both
            # backup and writer locks, before inspecting any candidate files.
            require_offline()
            require_static_offline()
            for attribute, name in (('images', 'account-images'), ('meta', 'account-meta')):
                descriptor = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=self.journal.fd)
                setattr(self, attribute, descriptor)
                info = os.fstat(descriptor)
                if info.st_uid != 0 or info.st_mode & 0o077:
                    raise ValueError('Unprotected publication directory')
            return self
        except BaseException:
            self.__exit__(None, None, None)
            raise

    def __exit__(self, *unused):
        for attribute in ('meta', 'images'):
            descriptor = getattr(self, attribute)
            if descriptor is not None:
                os.close(descriptor)
                setattr(self, attribute, None)
        if self.journal is not None:
            self.journal.__exit__(None, None, None)
            self.journal = None
        if self.backup is not None:
            self.backup.__exit__(None, None, None)
            self.backup = None

    def _held(self):
        if self.journal is None:
            raise PermissionError('Held publication context required')
        self.journal._held()
        if self.images is None or self.meta is None or self.backup is None:
            raise PermissionError('Held offline publication context required')

    def _file(self, parent, name, size=None, raw=False):
        try:
            descriptor = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
        except FileNotFoundError:
            return None
        try:
            before = os.fstat(descriptor)
            private_file(before)
            if size is not None and before.st_size not in (size if isinstance(size, tuple) else (size,)) or raw and before.st_size > MAX_MANIFEST:
                raise ValueError('Publication file capacity mismatch')
            digest = hashlib.sha256()
            chunks = []
            total = 0
            with os.fdopen(descriptor, 'rb', closefd=False) as stream:
                while True:
                    chunk = stream.read(min(1024**2, before.st_size - total + 1))
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > before.st_size or raw and total > MAX_MANIFEST:
                        raise ValueError('Publication file grew while reading')
                    digest.update(chunk)
                    if raw:
                        chunks.append(chunk)
            if total != before.st_size:
                raise ValueError('Publication file shortened while reading')
            after = os.fstat(descriptor)
            if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                raise ValueError('Publication file changed while reading')
            return (digest.hexdigest(), b''.join(chunks)) if raw else digest.hexdigest()
        finally:
            os.close(descriptor)

    def _names(self, record):
        transaction, owner = record['transaction'], record['owner']
        return {'active': owner + '.img', 'candidate': '.quota-' + transaction + '.img',
                'old': '.quota-old-' + transaction + '.img', 'manifest': owner + '.json',
                'old_manifest': '.quota-old-' + transaction + '.json',
                'new_manifest': '.quota-new-' + transaction + '.json',
                'restore_manifest': '.quota-restore-' + transaction + '.json'}

    def require_detached(self, owner, images):
        self._held()
        # Do not detach anything: any mapping is an external quiescence failure.
        for name in images:
            path = self.journal.base / 'account-images' / name
            result = subprocess.run(['losetup', '-j', str(path)], check=True, capture_output=True, timeout=10)
            if result.stdout.strip():
                raise ValueError('Publication image remains attached')
        frozen = '.freeze-' + owner
        try:
            os.stat(frozen, dir_fd=self.meta, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise ValueError('Freeze recovery required')

    def inspect(self):
        self._held()
        return self._inspect_record(self.journal.read())

    def _inspect_record(self, record, *, retained_at=None):
        self._held()
        if record['phase'] not in ('verified', 'publishing', 'published') or record['aborted']:
            raise ValueError('Journal does not permit publication')
        names = self._names(record)
        retained_at = retained_at or {}
        if names['old'] in retained_at:
            path = self.journal.base / ('.quota-retained-' + self.batch[0]) / names['old']
            self.require_detached(record['owner'], [path])
        self.require_detached(record['owner'], [names[key] for key in ('active', 'candidate', 'old')])
        published = record['phase'] == 'published'
        sizes = record['target_mib'] * MIB if published else (record['source_mib'] * MIB, record['target_mib'] * MIB)
        active = self._file(self.images, names['active'], sizes)
        candidate = self._file(self.images, names['candidate'], record['target_mib'] * MIB)
        old = self._file(retained_at.get(names['old'], self.images), names['old'], record['source_mib'] * MIB)
        if active == record['source_sha256'] and old is None and candidate == record['candidate_sha256']:
            state = 'prepared'
            self._file(self.images, names['active'], record['source_mib'] * MIB)
        elif active is None and old == record['source_sha256'] and candidate == record['candidate_sha256']:
            state = 'old_retained'
        elif active == record['candidate_sha256'] and old == record['source_sha256'] and candidate is None:
            state = 'candidate_active'
            if not published:
                self._file(self.images, names['active'], record['target_mib'] * MIB)
        else:
            raise ValueError('Ambiguous image publication state')
        current = self._file(self.meta, names['manifest'], raw=True)
        retained = self._file(retained_at.get(names['old_manifest'], self.meta), names['old_manifest'], raw=True)
        if current is None:
            raise ValueError('Missing active account manifest')
        if state != 'prepared' and retained is None:
            raise ValueError('Missing retained original manifest')
        if retained is not None and retained[0] != record['source_manifest_sha256']:
            raise ValueError('Unrelated retained manifest')
        original = retained if retained is not None else current
        if original[0] != record['source_manifest_sha256']:
            raise ValueError('Original account manifest fingerprint mismatch')
        old_data = manifest(original[1], record)
        if old_data['generation'] != record['old_generation'] or old_data['quota_mib'] != record['source_mib']:
            raise ValueError('Original account generation or quota mismatch')
        new_data = {**old_data, 'generation': record['new_generation'], 'quota_mib': record['target_mib']}
        if current[0] != record['source_manifest_sha256']:
            if state != 'candidate_active' or manifest(current[1], record) != new_data or retained is None:
                raise ValueError('Unexpected active manifest')
            state = 'manifest_published'
        if self._file(self.meta, names['restore_manifest'], raw=True) is not None:
            raise ValueError('Rollback temporary conflicts with forward publication')
        temporary = self._file(self.meta, names['new_manifest'], raw=True)
        if temporary is not None and (state != 'candidate_active' or manifest(temporary[1], record) != new_data):
            raise ValueError('Unrelated manifest staging file')
        if record['phase'] == 'verified' and state != 'prepared' or record['phase'] == 'published' and state != 'manifest_published':
            raise ValueError('Journal and publication state disagree')
        return {'state': state, 'record': record, 'names': names, 'old_raw': original[1], 'new_data': new_data, 'retained': retained is not None, 'temporary': temporary is not None}

    def _create(self, parent, name, raw):
        descriptor = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=parent)
        try:
            os.fchmod(descriptor, 0o600)
            with os.fdopen(descriptor, 'wb', closefd=False) as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(descriptor)
        finally:
            os.close(descriptor)
        os.fsync(parent)

    def _sync_inventory(self, view):
        # A previous process may have died after rename but before directory
        # fsync. Seal observed files and names again before advancing intent.
        names = view['names']
        for parent, keys in ((self.images, ('active', 'candidate', 'old')),
                             (self.meta, ('manifest', 'old_manifest', 'new_manifest', 'restore_manifest'))):
            for key in keys:
                try:
                    descriptor = os.open(names[key], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
                except FileNotFoundError:
                    continue
                try:
                    private_file(os.fstat(descriptor))
                    os.fsync(descriptor)
                finally:
                    os.close(descriptor)
            os.fsync(parent)

    def publish(self):
        view = self.inspect()
        self._sync_inventory(view)
        view = self.inspect()
        record, names = view['record'], view['names']
        if record['phase'] == 'published':
            return 'published_fenced'
        if record['phase'] == 'verified':
            self.journal.transition(record['transaction'], 'verified', record['old_generation'], 'publishing')
        if not view['retained']:
            self._create(self.meta, names['old_manifest'], view['old_raw'])
        if view['state'] == 'prepared':
            rename_noreplace(self.images, names['active'], names['old'])
            view = self.inspect()
        if view['state'] == 'old_retained':
            rename_noreplace(self.images, names['candidate'], names['active'])
            view = self.inspect()
        if view['state'] == 'candidate_active':
            if not view['temporary']:
                self._create(self.meta, names['new_manifest'], json.dumps(view['new_data'], sort_keys=True, separators=(',', ':')).encode('ascii'))
            os.replace(names['new_manifest'], names['manifest'], src_dir_fd=self.meta, dst_dir_fd=self.meta)
            os.fsync(self.meta)
            view = self.inspect()
        if view['state'] != 'manifest_published':
            raise ValueError('Publication remains incomplete')
        self._sync_inventory(view)
        self.inspect()
        self.journal.transition(record['transaction'], 'publishing', record['old_generation'], 'published')
        return 'published_fenced'

    def inspect_rollback(self):
        self._held()
        return self._inspect_rollback_record(self.journal.read())

    def _inspect_rollback_record(self, record, *, retained_at=None):
        self._held()
        retained_at = retained_at or {}
        if record['phase'] not in ('rolling_back', 'rolled_back') or record['aborted']:
            raise ValueError('Journal does not permit rollback')
        names = self._names(record)
        if names['candidate'] in retained_at:
            path = self.journal.base / ('.quota-retained-' + self.batch[0]) / names['candidate']
            self.require_detached(record['owner'], [path])
        self.require_detached(record['owner'], [names[key] for key in ('active', 'candidate', 'old')])
        active = self._file(self.images, names['active'], (record['source_mib'] * MIB, record['target_mib'] * MIB))
        candidate = self._file(retained_at.get(names['candidate'], self.images), names['candidate'], record['target_mib'] * MIB)
        old = self._file(self.images, names['old'], record['source_mib'] * MIB)
        if active == record['candidate_sha256'] and old == record['source_sha256'] and candidate is None:
            state = 'candidate_active'
        elif active is None and old == record['source_sha256'] and candidate == record['candidate_sha256']:
            state = 'candidate_retained'
        elif active == record['source_sha256'] and old is None and candidate == record['candidate_sha256']:
            state = 'source_active'
        else:
            raise ValueError('Ambiguous rollback image state')
        current = self._file(self.meta, names['manifest'], raw=True)
        retained = self._file(retained_at.get(names['old_manifest'], self.meta), names['old_manifest'], raw=True)
        if current is None or retained is not None and retained[0] != record['source_manifest_sha256']:
            raise ValueError('Missing or unrelated rollback manifest')
        original = retained if retained is not None else current
        if original[0] != record['source_manifest_sha256']:
            raise ValueError('Original manifest required for rollback')
        old_data = manifest(original[1], record)
        if old_data['generation'] != record['old_generation'] or old_data['quota_mib'] != record['source_mib']:
            raise ValueError('Original rollback generation mismatch')
        new_data = {**old_data, 'generation': record['new_generation'], 'quota_mib': record['target_mib']}
        original_current = current[0] == record['source_manifest_sha256']
        if not original_current and (retained is None or manifest(current[1], record) != new_data):
            raise ValueError('Unrelated active rollback manifest')
        if state != 'source_active' and retained is None:
            raise ValueError('Retained rollback manifest missing')
        forward_temp = self._file(retained_at.get(names['new_manifest'], self.meta), names['new_manifest'], raw=True)
        if forward_temp is not None and manifest(forward_temp[1], record) != new_data:
            raise ValueError('Unrelated retained publication temporary')
        restore_temp = self._file(self.meta, names['restore_manifest'], raw=True)
        if restore_temp is not None and (restore_temp[0] != record['source_manifest_sha256'] or state != 'source_active' or original_current):
            raise ValueError('Ambiguous rollback manifest temporary')
        if state == 'source_active' and original_current:
            state = 'original_manifest_restored'
        if record['phase'] == 'rolled_back' and state != 'original_manifest_restored':
            raise ValueError('Completed rollback inventory disagrees')
        return {'state': state, 'record': record, 'names': names, 'old_raw': original[1],
                'restore_temporary': restore_temp is not None, 'new_data': new_data,
                'retained': retained is not None, 'temporary': forward_temp is not None}

    def rollback(self):
        self._held()
        record = self.journal.read()
        if record['phase'] in ('publishing', 'published'):
            # Independently validate forward inventory before recording reverse
            # intent. No image or manifest mutation precedes durable intent.
            view = self.inspect()
            self._sync_inventory(view)
            self.inspect()
            self.journal.begin_rollback(record['transaction'], record['phase'], record['old_generation'])
        view = self.inspect_rollback()
        self._sync_inventory(view)
        view = self.inspect_rollback()
        record, names = view['record'], view['names']
        if record['phase'] == 'rolled_back':
            return 'rolled_back_fenced'
        if view['state'] == 'candidate_active':
            rename_noreplace(self.images, names['active'], names['candidate'])
            view = self.inspect_rollback()
        if view['state'] == 'candidate_retained':
            rename_noreplace(self.images, names['old'], names['active'])
            view = self.inspect_rollback()
        if view['state'] == 'source_active':
            if not view['restore_temporary']:
                self._create(self.meta, names['restore_manifest'], view['old_raw'])
            os.replace(names['restore_manifest'], names['manifest'], src_dir_fd=self.meta, dst_dir_fd=self.meta)
            os.fsync(self.meta)
            view = self.inspect_rollback()
        if view['state'] != 'original_manifest_restored':
            raise ValueError('Rollback remains incomplete')
        self._sync_inventory(view)
        self.inspect_rollback()
        self.journal.finish_rollback(record['transaction'], record['old_generation'])
        return 'rolled_back_fenced'
