"""Pure bounded quota-config plan. Never writes/applies configuration or secrets.

Only single-line dotenv assignments/comments are supported. Quoted multiline
values and backslash continuations are refused even for unrelated settings:
editing an ambiguous file could rewrite text inside a secret value. Errors and
repr never include configuration bytes. Missing old platform limits remain
unknown; this module does not infer a running broker's historical defaults.
"""
from dataclasses import dataclass, field
import hashlib
import importlib.util
import pathlib
import re
import shlex

_SPEC = importlib.util.spec_from_file_location('_quota_policy_renderer', pathlib.Path(__file__).with_name('configure-storage-policy.py'))
_POLICY = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(_POLICY)
MAX_BYTES = 1024 * 1024
TARGETS = {'USER_STORAGE_MB': '512', 'PLATFORM_STORAGE_MB': '163840'}


@dataclass(frozen=True)
class ConfigPlan:
    old_env: bytes = field(repr=False)
    new_env: bytes = field(repr=False)
    old_policy: bytes = field(repr=False)
    new_policy: bytes = field(repr=False)
    old_env_sha256: str
    new_env_sha256: str
    old_policy_sha256: str
    new_policy_sha256: str
    old_platform_mib: int | None
    old_platform_explicit: bool
    old_env_reserve_explicit: bool
    old_policy_reserve_explicit: bool


def _scan(raw, *, policy_only=False):
    if not isinstance(raw, bytes) or len(raw) > MAX_BYTES or b'\x00' in raw:
        raise ValueError('Invalid bounded quota configuration')
    text = raw.decode('utf-8')
    if any((ord(char) < 32 and char not in '\t\r\n') or char in '\x85\u2028\u2029' for char in text):
        raise ValueError('Unsupported configuration control characters')
    entries = {}
    lines = raw.splitlines(keepends=True)
    for index, line in enumerate(lines):
        decoded = line.decode('utf-8')
        body = decoded[:-2] if decoded.endswith('\r\n') else decoded[:-1] if decoded.endswith('\n') else decoded
        if '\r' in body:
            raise ValueError('Unsupported configuration line ending')
        if not body.strip() or body.lstrip().startswith('#'):
            continue
        match = re.fullmatch(r'\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)', body)
        if match is None:
            raise ValueError('Unsupported single-line configuration')
        key, value = match.groups()
        # No shell evaluation; shlex detects unterminated quoted/escaped lines.
        shlex.split(value, comments=True, posix=True)
        if policy_only and key not in _POLICY.KEYS:
            raise ValueError('Unknown broker setting would be lost')
        if key in _POLICY.KEYS or key == 'PROJECT_STORAGE_MB':
            if key in entries:
                raise ValueError('Duplicate quota configuration setting')
            entries[key] = index
    return text, lines, entries


def _replace(line, value):
    text = line.decode('utf-8')
    ending = '\r\n' if text.endswith('\r\n') else '\n' if text.endswith('\n') else ''
    body = text[:-len(ending)] if ending else text
    match = re.fullmatch(r"(\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*)(('[^']*'|\"[^\"]*\"|[^\s#]+))(\s*(?:#.*)?)", body)
    if match is None:
        raise ValueError('Unsupported target quota assignment')
    token = match.group(2)
    quote = token[0] if token[0] in ('\"', "'") else ''
    return (match.group(1) + quote + value + quote + match.group(4) + ending).encode('utf-8')


def plan_quota_config(old_env, old_root_policy):
    """Return secret-bearing bytes privately; caller must protect saved plans.

    This is syntax/config consistency only, not filesystem/DB migration approval.
    """
    try:
        env_text, lines, env_keys = _scan(old_env)
        root_text, _, root_keys = _scan(old_root_policy, policy_only=True)
        old = _POLICY.parse_policy(env_text)
        root = _POLICY.parse_policy(root_text)
        for required in ('STORAGE_MODE', 'USER_STORAGE_MB'):
            if required not in env_keys or required not in root_keys:
                raise ValueError('Explicit account configuration required')
        if old['STORAGE_MODE'] != 'account' or root['STORAGE_MODE'] != 'account':
            raise ValueError('Account storage mode required')
        for key in ('STORAGE_MODE', 'USER_STORAGE_MB', 'MAX_PROJECTS', 'HOST_DISK_RESERVE_MB'):
            if old[key] != root[key]:
                raise ValueError('Environment and root policy disagree')
        env_platform = 'PLATFORM_STORAGE_MB' in env_keys
        root_platform = 'PLATFORM_STORAGE_MB' in root_keys
        if env_platform != root_platform or env_platform and old['PLATFORM_STORAGE_MB'] != root['PLATFORM_STORAGE_MB']:
            raise ValueError('Ambiguous old physical disk budget')
        new_settings = {**old, **TARGETS}
        new_policy = _POLICY.render_policy(new_settings)
        checked = _POLICY.parse_policy(new_policy.decode('ascii'))
        if checked != new_settings:
            raise ValueError('Invalid target quota policy')
        for key, value in TARGETS.items():
            if key in env_keys:
                lines[env_keys[key]] = _replace(lines[env_keys[key]], value)
        # Older account-mode APIs expose the project setting directly. Never
        # advertise more space than the pool or raise a stricter local limit.
        if 'PROJECT_STORAGE_MB' in env_keys:
            index = env_keys['PROJECT_STORAGE_MB']
            values = shlex.split(lines[index].decode().split('=', 1)[1], comments=True, posix=True)
            if (len(values) != 1 or not re.fullmatch('[1-9][0-9]{0,3}', values[0])
                    or not 64 <= int(values[0]) <= 4096):
                raise ValueError('Invalid legacy project storage setting')
            if int(values[0]) > int(TARGETS['USER_STORAGE_MB']):
                lines[index] = _replace(lines[index], TARGETS['USER_STORAGE_MB'])
        new_env = b''.join(lines)
        if not env_platform:
            ending = b'\r\n' if b'\r\n' in old_env else b'\n'
            if new_env and not new_env.endswith(b'\n'):
                new_env += ending
            new_env += b'PLATFORM_STORAGE_MB=163840' + ending
        if len(new_env) > MAX_BYTES or _POLICY.parse_policy(new_env.decode('utf-8')) != checked:
            raise ValueError('Generated quota configuration is inconsistent')
        return ConfigPlan(old_env, new_env, old_root_policy, new_policy,
                          hashlib.sha256(old_env).hexdigest(), hashlib.sha256(new_env).hexdigest(),
                          hashlib.sha256(old_root_policy).hexdigest(), hashlib.sha256(new_policy).hexdigest(),
                          int(old['PLATFORM_STORAGE_MB']) if env_platform else None, env_platform,
                          'HOST_DISK_RESERVE_MB' in env_keys, 'HOST_DISK_RESERVE_MB' in root_keys)
    except (ValueError, UnicodeError, TypeError):
        raise ValueError('Quota configuration plan refused: check single-line syntax and matching explicit account policy') from None


def plan_with_verified_budget(env, policy, *, source_mib):
    """Prepare a separate, explicit rollback baseline before taking any snapshot.

    The caller verifies the old broker's effective budget independently. If
    missing, pin it in both inputs before planning. Never use these generated
    bytes as evidence about files that have not actually been installed.
    """
    if type(source_mib) is not int or not 64 <= source_mib <= 1048576:
        raise ValueError('Explicit source disk budget required')
    source = plan_quota_config(env, policy)
    if source.old_platform_explicit:
        if source.old_platform_mib != source_mib:
            raise ValueError('Effective budget differs from stored configuration')
        return source

    def pin(raw):
        ending = b'\r\n' if b'\r\n' in raw else b'\n'
        separator = b'' if raw.endswith(b'\n') else ending
        return raw + separator + b'PLATFORM_STORAGE_MB=' + str(source_mib).encode('ascii') + ending

    return plan_quota_config(pin(env), pin(policy))
