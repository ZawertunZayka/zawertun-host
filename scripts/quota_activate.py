#!/usr/bin/env python3
"""Offline SQL-to-storage handoff. Never starts services or clears the fence."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess

from account_quota_journal import identity
import quota_config_activation as activation
from quota_config_plan import _POLICY
from quota_config_snapshot import _read, recover
from quota_cutover_plan import MAX_BYTES, load, owner_map
from quota_inputs import save_evidence
from quota_finalize import check_budget

PLAN_LIMIT = 32 * 1024**2


def _pinned(fd, name, maximum, expected):
    raw = _read(fd, name, maximum)
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError('Unreviewed SQL evidence')
    return raw


def _match(inputs, plan, db, batch, config):
    if (inputs['format'] != 'quota-inputs-v1' or plan['format'] != 'quota-maintenance-v1'
            or inputs['database'] != plan['database']
            or any(item['batch'] != batch or item['sourceConfigSha256'] != config.old_env_sha256
                   for item in (inputs, plan))):
        raise ValueError('SQL handoff mismatch')
    rows = owner_map(db['owners'])
    for key, field in (('plans', 'input'), ('existing', 'pool')):
        if not isinstance(plan[key], list) or not isinstance(inputs[key], list) or len(inputs[key]) != len(plan[key]):
            raise ValueError('Invalid plan collection')
        for original, saved in zip(inputs[key], plan[key]):
            if json.dumps(original, sort_keys=True) != json.dumps(saved[field], sort_keys=True):
                raise ValueError('SQL plan differs from storage export')
            row = rows.pop(original['owner'])
            if key == 'existing':
                if row['kind'] != 'unchanged_allocated' or row['targetGeneration'] != original['sourceGeneration']:
                    raise ValueError('Stable pool changed')
            elif row['planHash'] != saved['hash'] or row['transaction'] != original['transaction']:
                raise ValueError('Unexpected committed transaction')
    if rows:
        raise ValueError('SQL owner absent from plan')


def run(action, batch, evidence, snapshot_sha256, plan_sha256, summary_sha256):
    identity(batch)
    if os.geteuid() != 0 or action not in ('apply', 'rollback'):
        raise ValueError('Invalid activation request')
    base = activation.ENV_PATH.parent / 'data'
    config = recover(evidence, batch, snapshot_sha256)
    if not config.old_platform_explicit:
        raise ValueError('Explicit rollback budget required')
    parent = _POLICY.protected_parent(evidence / 'inputs.json')
    try:
        if stat.S_IMODE(os.fstat(parent).st_mode) != 0o700:
            raise ValueError('Private evidence required')
        db = _pinned(parent, 'db-summary.json', MAX_BYTES, summary_sha256)
        plan = _pinned(parent, 'plan.json', PLAN_LIMIT, plan_sha256)
        inputs = _read(parent, 'inputs.json', PLAN_LIMIT)
        _match(load(inputs, PLAN_LIMIT), load(plan, PLAN_LIMIT), load(db), batch, config)
        absent = _read(parent, 'absence.json', MAX_BYTES)
        args = base, batch, evidence, snapshot_sha256
        root = activation.collect_root(*args, db, absent)
        for reverse in (False, True):
            check_budget(config, db, reverse=reverse)
        started = os.path.lexists(base / ('.quota-config-' + batch + '.begin'))
        if (started or action == 'rollback') and _read(parent, 'root-inventory.json', MAX_BYTES) != root:
            raise ValueError('Original inventory required for recovery')
        save_evidence(parent, 'root-inventory.json', '.root-inventory.next', root, MAX_BYTES)
        # Revalidate the actual images, manifests and receipts under the publication
        # locks, even on a retry after the first configuration file was replaced.
        return activation.activate(*args, root, db, rollback=action == 'rollback')
    finally:
        os.close(parent)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=('apply', 'rollback'))
    parser.add_argument('batch')
    parser.add_argument('evidence', type=Path)
    for name in ('snapshot', 'plan', 'summary'):
        parser.add_argument('--' + name + '-sha256', required=True)
    try:
        print(run(**vars(parser.parse_args())))
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Quota activation refused. Keep services stopped and inspect private evidence.\n')
