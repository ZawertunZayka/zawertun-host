#!/usr/bin/env python3
"""Run one fenced PostgreSQL quota phase on the supported Ubuntu installation."""
import argparse
import contextlib
import shutil
import hashlib
import json
import os
from pathlib import Path
import subprocess

from account_quota_journal import identity
from account_quota_publication import Publication
import quota_config_activation as activation
from quota_activate import PLAN_LIMIT, _match, _pinned
from quota_config_plan import _POLICY
from quota_config_snapshot import _read, recover
from quota_cutover_plan import MAX_BYTES, load, validate_cutover
from quota_finalize import _check_boot_paths, check_budget, check_sql
from quota_images import _verify_journal
from quota_inputs import _build, save_evidence
from quota_pg_stage import VOLUME, checked_dir
from quota_pg_worker import cluster, execute, verify_kit, workspace
from quota_retention import _open_private

ACTIONS = ('prepare', 'verify-source', 'apply', 'verify-apply', 'rollback')


def require_fence():
    # A Docker socket activation or reboot must not create another database writer.
    for name in ('docker.service', 'docker.socket', 'zawertun-storage.service'):
        status = subprocess.run(['/usr/bin/systemctl', 'show', '-p', 'ActiveState', '-p', 'LoadState',
                                 '-p', 'UnitFileState', name], capture_output=True, timeout=10, check=True)
        if set(status.stdout.splitlines()) != {b'ActiveState=inactive', b'LoadState=masked', b'UnitFileState=masked'}:
            raise ValueError('Persistent offline fence required')


def _phase(pub, action, batch, config, fd, inputs, snapshot_sha256, journal_sha256, summary):
    records = pub.journal.read_batch()
    _verify_journal(batch, records, journal_sha256)
    parent = pub.journal.fd
    names = set(os.listdir(parent))
    if '.quota-abort-'+batch in names or any(n.startswith('.quota-closed-'+batch+'-') for n in names):
        raise ValueError('Unexpected recovery phase')
    directory = '.quota-retained-'+batch
    if directory in names:
        with contextlib.ExitStack() as stack:
            if os.listdir(_open_private(parent, directory, stack)):
                raise ValueError('Restore retained files before reversing SQL')
    _check_boot_paths(pub.journal.base)
    target = action == 'verify-apply'
    env, policy = (config.new_env, config.new_policy) if target else (config.old_env, config.old_policy)
    for path, expected in ((activation.ENV_PATH, env), (activation.POLICY_PATH, policy)):
        if _POLICY.read_environment(path).encode() != expected:
            raise ValueError('Configuration changed')
    if action == 'prepare':
        phases = ('verified',)
    elif action == 'verify-source':
        phases = ('verified', 'publishing', 'published')
    else:
        phases = ('published',)
    absent = load(_read(fd, 'absence.json', MAX_BYTES))
    stable = {}
    if _build(pub, config, batch, 'zawertun', absent, phases, unchanged=stable) != inputs:
        raise ValueError('Storage no longer matches approved inputs')
    activation.check_unchanged(fd, batch, snapshot_sha256, stable)
    receipts = activation.read_receipts(parent,batch)
    if summary is None:
        if any(value is not None for value in receipts):
            raise ValueError('Configuration already changed')
    else:
        root = _read(fd, 'root-inventory.json', MAX_BYTES)
        review = validate_cutover(config, root, summary)
        token = activation._evidence_token(batch, snapshot_sha256, review, records, stable)
        if not activation.committed(receipts,token,action=='rollback'):
            raise ValueError('Missing matching configuration receipts')
        check_budget(config, summary, reverse=action=='rollback')


def _validate_plan(doc, raw):
    plan = load(raw, PLAN_LIMIT)
    if (plan['format'] != 'quota-maintenance-v1'
            or any(plan[k] != doc[k] for k in ('batch', 'database', 'sourceConfigSha256'))
            or [item['input'] for item in plan['plans']] != doc['plans']
            or [item['pool'] for item in plan['existing']] != doc['existing']):
        raise ValueError('SQL and filesystem plans differ')
    return plan


def run(action, batch, evidence, kit_sha256, snapshot_sha256, journal_sha256,
        inputs_sha256, plan_sha256=None, summary_sha256=None):
    identity(batch)
    if (os.geteuid() != 0 or action not in ACTIONS or (action == 'prepare') != (plan_sha256 is None)
            or (action in ('rollback','verify-apply')) != (summary_sha256 is not None)):
        raise ValueError('Unexpected SQL phase parameters')
    require_fence()
    system_id = verify_kit(kit_sha256)
    config = recover(evidence, batch, snapshot_sha256)
    if not config.old_platform_explicit:
        raise ValueError('Explicit source budget required')
    base = activation.ENV_PATH.parent / 'data'
    with contextlib.ExitStack() as stack:
        fd = checked_dir(evidence)
        stack.callback(os.close, fd)
        inputs = _pinned(fd, 'inputs.json', PLAN_LIMIT, inputs_sha256)
        doc = load(inputs, PLAN_LIMIT)
        if (doc['database'] != 'zawertun' or doc['batch'] != batch
                or doc['sourceConfigSha256'] != config.old_env_sha256):
            raise ValueError('Wrong installation')
        pub = stack.enter_context(Publication(base, batch=(batch,doc['plans'][0]['owner'])))
        files = set(os.listdir(fd))
        if action in ('prepare','verify-source') and files.intersection(
                ('db-summary.json','.db-summary.json.next','root-inventory.json','sql-apply.sha256','sql-rollback.sha256')):
            raise ValueError('Unexpected SQL results')
        if action != 'verify-source' and files.intersection(('sql-source.sha256','.sql-source.sha256.next')):
            raise ValueError('Source cancellation already selected')
        raw = inputs
        summary = None
        if plan_sha256 is not None:
            raw = _pinned(fd, 'plan.json', PLAN_LIMIT, plan_sha256)
            plan = _validate_plan(doc, raw)
        if summary_sha256 is not None:
            summary = _pinned(fd,'db-summary.json',MAX_BYTES,summary_sha256)
            _match(doc,plan,load(summary),batch,config)
        _phase(pub, action, batch, config, fd, inputs, snapshot_sha256, journal_sha256, summary)
        reserve = int(_POLICY.parse_policy(config.old_policy.decode())['HOST_DISK_RESERVE_MB'])
        if shutil.disk_usage(VOLUME).free < reserve * 1024**2:
            raise ValueError('Insufficient disk reserve for SQL maintenance')
        require_fence()
        with workspace() as (_, sockets), cluster(VOLUME, sockets, expected=system_id):
            result = execute(sockets, 'zawertun', action, raw, summary)
            if action == 'rollback':
                if result != b'rolled_back':
                    raise ValueError('Unknown rollback result')
                result = execute(sockets, 'zawertun', 'verify-rollback', raw, summary)
        require_fence()
        if action == 'prepare':
            _validate_plan(doc, result)
            name, maximum = 'plan.json', PLAN_LIMIT
        elif action == 'apply':
            _match(doc,plan,load(result),batch,config)
            name, maximum = 'db-summary.json', MAX_BYTES
        elif action == 'verify-source':
            proof = hashlib.sha256('\n'.join(('quota-source-v1',batch,config.old_env_sha256,plan_sha256)).encode())
            if result != proof.hexdigest().encode():
                raise ValueError('Source verification failed')
            name, maximum = 'sql-source.sha256', 64
        else:
            direction = 'rollback' if action == 'rollback' else 'apply'
            check_sql(batch,direction,config,summary,result.decode('ascii'))
            name, maximum = 'sql-'+direction+'.sha256', 64
        save_evidence(fd,name,'.'+name+'.next',result,maximum)
        return dict(phase=action, evidence=name, sha256=hashlib.sha256(result).hexdigest(),
                    database_stopped=True, fenced=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=ACTIONS)
    parser.add_argument('batch')
    parser.add_argument('evidence', type=Path)
    for name in ('kit','snapshot','journal','inputs','plan','summary'):
        parser.add_argument('--'+name+'-sha256', required=name not in ('plan','summary'))
    try:
        print(json.dumps(run(**vars(parser.parse_args()))))
    except (ValueError, KeyError, TypeError, IndexError, OSError, RuntimeError, subprocess.SubprocessError):
        parser.exit(1, 'SQL phase refused or outcome unknown. Keep all writers stopped and verify the batch.\n')
