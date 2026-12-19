#!/usr/bin/env python3
"""Resume only approved, previously running PHP and SFTP containers after quota maintenance."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

from account_quota_journal import identity
from assess_account_quota import existing_lock
from quota_abort import run as cancellation
from quota_close import run as closure
from quota_config_snapshot import _read
from quota_inputs import save_evidence
from quota_pg_stage import checked_dir

SOCKET = '/var/lib/docker/volumes/zawertun_runtime_socket/_data/runtime.sock'
LIMIT = 2 * 1024**2
MANIFEST = 'runtime-before.json'
DRAINED = 'runtime-drained.sha256'
DONE = 'runtime-resumed.sha256'
BASE = {'zh-postgres', 'zh-mariadb', 'zh-runtime'}
SQL = """
SELECT coalesce(json_agg(json_build_object(
 'project',p.id, 'owner',p.user_id, 'uid',coalesce(p.runtime_uid,1000), 'container',p.container_id,
 'image',r.applied_image_id, 'generation',r.generation,
 'network',r.applied_network_id, 'sftp_network',s.applied_network_id,
 'sftp_network_name',s.applied_network_name, 'sftp_port',s.port,
 'sftp',s.container_id, 'sftp_image',s.applied_image_id, 'sftp_generation',s.generation
) ORDER BY p.id),'[]'::json)
FROM projects p JOIN users u ON u.id=p.user_id
JOIN project_runtime_configuration r ON r.project_id=p.id AND r.owner_id=p.user_id
  AND r.state='applied' AND r.container_id=p.container_id AND r.applied_runtime=p.runtime
  AND r.applied_slug=p.slug AND r.applied_memory_mb=p.memory_mb
LEFT JOIN project_sftp_configuration s ON s.project_id=p.id AND s.owner_id=p.user_id
  AND s.state='applied' AND s.port=p.sftp_port
WHERE NOT u.disabled AND (NOT u.banned OR (u.banned_until IS NOT NULL AND u.banned_until<=now()))
  AND p.status='running' AND p.execution_mode='docker' AND p.runtime='php'
"""


def docker(*args):
    return subprocess.run(['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock', *args],
                          timeout=20, check=True, capture_output=True).stdout


def approved():
    return json.loads(docker('exec', 'zh-postgres', 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
                             '-U', 'zawertun', '-d', 'zawertun', '-c', SQL))


def runtime(path, *, mutate=False):
    method = 'POST' if mutate else 'GET'
    result = subprocess.run(['/usr/bin/curl', '-q', '--fail', '--silent', '--max-time', '30',
                             '--max-filesize', str(8 * LIMIT), '--noproxy', '*', '--unix-socket',
                             SOCKET, '--request', method, 'http://localhost/containers/' + path],
                            timeout=35, check=True, capture_output=True)
    if not mutate:
        return json.loads(result.stdout)


def inventory(rows, containers):
    allowed, projects = {}, set()
    for row in rows:
        project, owner = row['project'], row['owner']
        identity(project)
        identity(owner)
        uid = row['uid']
        if project in projects or type(uid) is not int or not (uid == 1000 or 20000 <= uid <= 89999):
            raise ValueError('Ambiguous project or invalid storage UID')
        projects.add(project)
        for kind, field, prefix in [('p', 'container', ''), ('sftp', 'sftp', 'sftp_')]:
            cid = row[field]
            if kind == 'sftp' and cid is None:
                continue
            image = row[prefix+'image']
            if (not re.fullmatch('[a-f0-9]{64}', cid) or cid in allowed
                    or not re.fullmatch('sha256:[a-f0-9]{64}', image)):
                raise ValueError('Invalid applied runtime')
            network = row[prefix+'network']
            if not re.fullmatch('[a-f0-9]{64}', network):
                raise ValueError('Missing network identity')
            identity(row[prefix+'generation'])
            allowed[cid] = dict(kind=kind, project=project, owner=owner, uid=uid, image=image,
                                generation=row[prefix+'generation'], network=network)
            if kind == 'sftp':
                if (row['sftp_network_name'] not in ('zawertun-sftp', 'zawertun-egress')
                        or type(row['sftp_port']) is not int or not 1024 <= row['sftp_port'] <= 65535):
                    raise ValueError('Invalid SFTP configuration')
                allowed[cid].update(port=row['sftp_port'], network_name=row['sftp_network_name'])
    actual, active = {}, set()
    for container in containers:
        cid = container['Id']
        if cid not in allowed:
            if container['State'] not in ('exited', 'created'):
                raise ValueError('Unapproved active workload')
            continue
        row = allowed[cid]
        labels = container['Labels']
        if (cid in actual or container['Names'] != [f"/zh-{row['kind']}-{row['project']}"]
                or labels['zawertun.project'] != row['project']
                or row['kind'] == 'p' and labels['zawertun.owner'] != row['owner']
                or container['State'] not in ('running', 'exited', 'created')):
            raise ValueError('Ambiguous runtime state')
        actual[cid] = row
        if container['State'] == 'running':
            active.add(cid)
    if actual != allowed:
        raise ValueError('Missing approved runtime')
    parents = {actual[cid]['project'] for cid in active if actual[cid]['kind'] == 'p'}
    if any(actual[cid]['project'] not in parents for cid in active):
        raise ValueError('SFTP without running project')
    return actual, active


def inspect(cid, row, running):
    info = runtime(cid + '/json')
    labels = info['Config']['Labels']
    if (info['Id'] != cid or info['Image'] != row['image']
            or info['Name'] != f"/zh-{row['kind']}-{row['project']}"
            or labels['zawertun.project'] != row['project']
            or row['kind'] == 'p' and labels['zawertun.owner'] != row['owner']
            or info['State']['Running'] is not running
            or info['State']['Status'] not in (('running',) if running else ('exited', 'created'))):
        raise ValueError('Runtime identity or state changed')
    if running:
        settings = info['NetworkSettings']
        name = row.get('network_name', 'zh-net-' + row['project'])
        if settings['Networks'][name]['NetworkID'] != row['network']:
            raise ValueError('Runtime network changed')
        if row['kind'] == 'sftp' and settings['Ports']['2222/tcp'] != [
                {'HostIp': '127.0.0.1', 'HostPort': str(row['port'])}]:
            raise ValueError('SFTP binding changed')


def isolated(active):
    # No panel, tunnel, consoles, or other containers during the handoff.
    rows = docker('ps', '--no-trunc', '--format', '{{.ID}} {{.Names}}').decode().splitlines()
    running = dict(row.split() for row in rows)
    infrastructure = {cid for cid, name in running.items() if name in BASE}
    if (len(running) != len(rows) or len(infrastructure) != len(BASE)
            or set(running) != active | infrastructure or active & infrastructure):
        raise ValueError('Unexpected running services')



def observe(private):
    records, active = inventory(approved(), runtime('json'))
    if private:
        isolated(active)
    for cid in sorted(active):
        inspect(cid, records[cid], True)
    return records, active


def handoff(fd, action, batch, direction, snapshot, evidence, approved_digest, *, abort_proofs=()):
    records, active = observe(True)
    if action == 'capture':
        raw = json.dumps(dict(batch=batch, records=records, active=sorted(active)),
                         sort_keys=True, separators=(',', ':')).encode()
        save_evidence(fd, MANIFEST, '.'+MANIFEST+'.next', raw, LIMIT)
        return dict(previously_running=len(active), runtime_sha256=hashlib.sha256(raw).hexdigest())
    if action not in ('resume', 'drain'):
        raise ValueError('Invalid action')
    raw = _read(fd, MANIFEST, LIMIT)
    if hashlib.sha256(raw).hexdigest() != approved_digest:
        raise ValueError('Unexpected inventory digest')
    saved = json.loads(raw)
    wanted = set(saved['active'])
    if (batch != saved['batch'] or records != saved['records']
            or not active <= wanted <= records.keys()
            or {DONE, '.'+DONE+'.next'}.intersection(os.listdir(fd))):
        raise ValueError('Inventory drift or recovery already complete')
    stamp = approved_digest.encode()
    if action == 'drain':
        if DRAINED in os.listdir(fd):
            if active or _read(fd, DRAINED, 64) != stamp:
                raise ValueError('Already drained')
            return dict(stopped=0)
        # Stop file access before PHP. All commands go through the sole writer.
        for cid in sorted(active, key=lambda cid: (records[cid]['kind'], cid), reverse=True):
            inspect(cid, records[cid], True)
            runtime(cid + '/stop?t=9', mutate=True)
            inspect(cid, records[cid], False)
        if observe(True) != (records, set()):
            raise ValueError('Incomplete drain')
        save_evidence(fd, DRAINED, '.'+DRAINED+'.next', stamp, 64)
        return dict(stopped=len(active))
    if direction not in ('apply', 'rollback', 'abort') or not snapshot or _read(fd, DRAINED, 64) != stamp:
        raise ValueError('Missing drain proof')
    required = {records[cid]['project']: (records[cid]['owner'], records[cid]['uid']) for cid in wanted}
    if direction == 'abort':
        if len(abort_proofs) != 3 or not all(abort_proofs):
            raise ValueError('Missing source cancellation proofs')
        result = cancellation('verify-broker', batch, evidence, snapshot, *abort_proofs,
                              required_bindings=required)
        if result.get('broker_verified') is not True:
            raise ValueError('Unverified cancellation')
    elif any(abort_proofs) or closure('verify-broker', batch, direction, evidence, snapshot,
                                      required_bindings=required) != 'broker_verified':
        raise ValueError('Unverified mounts or broker')
    # A slow remount check can span account and project policy changes.
    # Re-read the complete authorization set once before the first start.
    if inventory(approved(), runtime('json')) != (records, active):
        raise ValueError('Runtime approval changed during storage verification')
    queue = sorted(wanted - active, key=lambda cid: (records[cid]['kind'], cid))
    # Verify the full set before admitting the first task. Re-check each
    # immutable ID at dispatch, including its parent before starting SFTP.
    for cid in queue:
        inspect(cid, records[cid], False)
    parents = {row['project']: cid for cid, row in records.items() if row['kind'] == 'p'}
    for cid in queue:
        row = records[cid]
        if row['kind'] == 'sftp':
            parent = parents[row['project']]
            if parent not in active:
                raise ValueError('Parent not resumed')
            inspect(parent, records[parent], True)
        inspect(cid, row, False)
        runtime(cid + '/start', mutate=True)
        inspect(cid, row, True)
        active.add(cid)
    if observe(True) != (records, wanted):
        raise ValueError('Incomplete resume')
    save_evidence(fd, DONE, '.'+DONE+'.next', approved_digest.encode(), 64)
    return dict(started=len(queue), verified_running=len(wanted))


def run(action, batch=None, evidence=None, direction=None, snapshot_sha256=None, runtime_sha256=None,
        journal_sha256=None, inputs_sha256=None, plan_sha256=None):
    if os.geteuid() != 0:
        raise PermissionError('Root required')
    if action == 'preview':
        records, active = observe(False)
        return dict(read_only=True, approved=len(records), running=len(active))
    identity(batch)
    if not evidence or not evidence.is_absolute():
        raise ValueError('Private evidence required')
    with existing_lock(Path('/run/zawertun-backup.lock')):
        fd = checked_dir(evidence)
        try:
            return handoff(fd, action, batch, direction, snapshot_sha256, evidence, runtime_sha256,
                           abort_proofs=(journal_sha256, inputs_sha256, plan_sha256))
        finally:
            os.close(fd)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('action', choices=('preview', 'capture', 'drain', 'resume'))
    parser.add_argument('--batch')
    parser.add_argument('--evidence', type=Path)
    parser.add_argument('--direction', choices=('apply', 'rollback', 'abort'))
    for key in ('journal', 'inputs', 'plan'):
        parser.add_argument('--'+key+'-sha256')
    parser.add_argument('--snapshot-sha256')
    parser.add_argument('--runtime-sha256')
    try:
        print(json.dumps(run(**vars(parser.parse_args()))))
    except (ValueError, KeyError, TypeError, RuntimeError, OSError, subprocess.SubprocessError):
        parser.exit(1, 'Runtime handoff incomplete. Keep traffic offline and check private evidence.\n')
