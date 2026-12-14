#!/usr/bin/env python3
"""Capture the running broker's budget, then pin it under offline locks."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import subprocess
import uuid

import quota_config_activation as activation
import quota_config_snapshot as snapshots
from account_quota_journal import PENDING, TEMPORARY, identity
from account_quota_publication import Publication
from quota_config_plan import MAX_BYTES, _POLICY, plan_with_verified_budget
from quota_preflight import broker, preview


def _key(batch):
    identity(batch)
    return str(uuid.uuid5(uuid.UUID(batch), 'original-budget-v1'))


def _digest(batch, original, budget):
    values = ['baseline-v1', batch, str(budget), *(hashlib.sha256(raw).hexdigest() for raw in original)]
    return hashlib.sha256('\n'.join(values).encode()).hexdigest()


@contextlib.contextmanager
def _files():
    with contextlib.ExitStack() as stack:
        pairs = []
        for path in (activation.ENV_PATH, activation.POLICY_PATH):
            fd = _POLICY.protected_parent(path)
            stack.callback(os.close, fd)
            pairs.append((fd, path.name))
        yield pairs


def _recover(batch, evidence, approved):
    with snapshots._directory(evidence, _key(batch), False) as fd:
        if set(os.listdir(fd)) != {'env', 'policy', 'budget', 'complete'}:
            raise ValueError('Incomplete original configuration')
        original = tuple(snapshots._read(fd, name, MAX_BYTES) for name in ('env', 'policy'))
        budget = int(snapshots._read(fd, 'budget', 8))
        if (_digest(batch, original, budget) != approved or
                snapshots._read(fd, 'complete', 64) != approved.encode('ascii')):
            raise ValueError('Unapproved original configuration')
        return original, plan_with_verified_budget(*original, source_mib=budget)


def _observe():
    with _files() as files:
        pair = activation._pair(files)
        status = preview(*pair, broker('health'), broker('host-usage'))
        if pair != activation._pair(files):
            raise ValueError('Configuration changed')
        return pair, status


def prepare(batch, evidence):
    key = _key(batch)
    original, status = _observe()
    budget = status['source_budget_mib']
    digest = _digest(batch, original, budget)
    with snapshots._directory(evidence, key, True) as fd:
        for name, data in zip(('env', 'policy'), original):
            snapshots._write(fd, name, data)
        snapshots._write(fd, 'budget', str(budget).encode('ascii'))
        os.fsync(fd)
        snapshots._write(fd, 'complete', digest.encode('ascii'))
        os.fsync(fd)
    return check(batch, evidence, digest)


def check(batch, evidence, approved):
    original, plan = _recover(batch, evidence, approved)
    current, status = _observe()
    if current != original or status['source_budget_mib'] != plan.old_platform_mib:
        raise ValueError('Broker or files changed since preparation')
    return dict(batch=batch, baseline_sha256=approved, source_budget_mib=plan.old_platform_mib,
                source_pool_mib=status['source_pool_mib'], baseline_required=status['baseline_required'],
                live_files_changed=False)


def pin(batch, evidence, approved):
    original, plan = _recover(batch, evidence, approved)
    base = activation.ENV_PATH.parent / 'data'
    target = plan.old_env, plan.old_policy
    digest = snapshots._digest(batch, plan)
    with Publication(base) as pub, _files() as files:
        names = set(os.listdir(pub.journal.fd))
        if {PENDING, TEMPORARY} & names or any(name.startswith(('.quota-config-' + batch,
                                                                '.quota-closed-' + batch)) for name in names):
            raise ValueError('Existing migration state')
        if os.path.lexists(evidence / ('quota-' + batch)):
            if snapshots.recover(evidence, batch, digest) != plan or activation._pair(files) != target:
                raise ValueError('Baseline changed after snapshot')
        else:
            activation._commit(files, original, target, _key(batch), False)
            if activation._pair(files) != target:
                raise ValueError('Unexpected baseline')
            saved = snapshots.capture(evidence, batch, activation.ENV_PATH, activation.POLICY_PATH,
                                      plan.old_env_sha256, plan.old_policy_sha256)
            if saved != digest:
                raise ValueError('Snapshot mismatch')
    return dict(batch=batch, snapshot_sha256=digest, source_budget_mib=plan.old_platform_mib,
                services_started=False, target_activated=False)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=('prepare', 'check', 'pin'))
    parser.add_argument('batch')
    parser.add_argument('evidence', type=Path)
    parser.add_argument('--baseline-sha256')
    args = parser.parse_args()
    if (args.action == 'prepare') != (args.baseline_sha256 is None):
        parser.error('Supply the approved digest for check and pin only')
    try:
        if args.action == 'prepare':
            result = prepare(args.batch, args.evidence)
        else:
            result = (pin if args.action == 'pin' else check)(args.batch, args.evidence, args.baseline_sha256)
        print(json.dumps(result))
    except (ValueError, KeyError, TypeError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'Quota baseline refused. Inspect private evidence before continuing.\n')
