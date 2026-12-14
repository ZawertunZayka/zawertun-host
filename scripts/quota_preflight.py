#!/usr/bin/env python3
"""Read-only comparison of running broker limits and the planned account migration."""
import json
import subprocess
import sys
from pathlib import Path

from quota_config_plan import _POLICY, plan_with_verified_budget

MIB = 1024 ** 2
SOCKET = '/run/zawertun-storage/storage.sock'


def broker(op):
    result = subprocess.run(
        ['/usr/bin/curl', '-q', '--silent', '--fail', '--max-time', '10', '--noproxy', '*',
         '--unix-socket', SOCKET, '-H', 'Content-Type: application/json',
         '--data-binary', json.dumps({'op': op}), 'http://localhost/'],
        capture_output=True, check=True, timeout=12)
    return json.loads(result.stdout)


def preview(env, policy, health, usage):
    if not isinstance(health, dict) or not isinstance(usage, dict):
        raise ValueError('Missing broker response')
    if health.get('ok') is not True or health.get('maintenance') or health.get('storage_mode') != 'account':
        raise ValueError('Shared broker not ready')
    budget = usage.get('active_storage_limit')
    if type(budget) is not int or budget % MIB:
        raise ValueError('Invalid reported budget')
    plan = plan_with_verified_budget(env, policy, source_mib=budget // MIB)
    old = _POLICY.parse_policy(plan.old_policy.decode())
    new = _POLICY.parse_policy(plan.new_policy.decode())
    quota, reserve = health.get('account_quota_mb'), usage.get('disk_free_reserve')
    if (type(quota) is not int or quota != int(old['USER_STORAGE_MB']) or
            type(reserve) is not int or reserve != int(old['HOST_DISK_RESERVE_MB']) * MIB):
        raise ValueError('Running broker disagrees with source settings')
    return {'read_only': True, 'ready_for_migration': False,
            'baseline_required': (plan.old_env, plan.old_policy) != (env, policy),
            'source_budget_mib': plan.old_platform_mib, 'target_budget_mib': int(new['PLATFORM_STORAGE_MB']),
            'source_pool_mib': quota, 'target_pool_mib': int(new['USER_STORAGE_MB']),
            'projects_per_account': int(new['MAX_PROJECTS'])}


if __name__ == '__main__':
    try:
        paths = (Path('/opt/zawertun-host/.env'), Path('/etc/zawertun-storage-policy.env'))
        source = tuple(_POLICY.read_environment(path).encode() for path in paths)
        result = preview(*source, broker('health'), broker('host-usage'))
        if source != tuple(_POLICY.read_environment(path).encode() for path in paths):
            raise ValueError('Configuration changed')
        print(json.dumps(result))
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit('Quota preflight refused. Check protected files, broker health and effective limits.')
