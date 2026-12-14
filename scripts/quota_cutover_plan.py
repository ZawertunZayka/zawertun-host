"""Pure batch consistency gate, never root/SQL attestation or cutover approval.

External complete=true inventories and DB summaries are caller assertions. This
module cannot prove the inventory is fresh/complete, hashes identify approved
SQL plans, images have hard quotas, or services are quiescent. Future callers
must validate the original complete SQL plans, not trust summary planHash. The current
single-owner fence also cannot orchestrate a multi-owner cutover; no per-owner
fence clearing is authorized here. Retained copies/archives are outside the
declared active-image sum and need a separate physical disk budget. No I/O/CLI.
"""
from dataclasses import dataclass
import hashlib
import json
import re
from account_quota_journal import identity, unique_pairs
from quota_config_plan import ConfigPlan, plan_quota_config, _POLICY

MAX_BYTES = 8 * 1024 * 1024
MAX_OWNERS = 10000  # Supported MAX_USERS ceiling, not a capacity claim.
SUMMARY_KEYS = {'owner', 'kind', 'planHash', 'transaction', 'targetGeneration',
                'sourceQuotaMb', 'targetQuotaMb', 'sourceConfigSha256', 'sourceAbsenceSha256',
                'projects', 'approvedReservations'}


@dataclass(frozen=True)
class CutoverSummary:
    owner_count: int
    allocated_owner_count: int
    unallocated_owner_count: int
    project_count: int
    approved_reservation_count: int
    declared_account_image_mib: int
    reserved_owner_count: int
    declared_reserved_account_mib: int
    total_committed_mib: int
    root_inventory_sha256: str
    db_summaries_sha256: str
    new_env_sha256: str
    new_policy_sha256: str
    consistency_only: bool = True
    readiness: bool = False
    attestation_verified: bool = False


def keys(value, expected):
    if not isinstance(value, dict) or set(value) != expected:
        raise ValueError('Unexpected cutover fields')


def digest(value):
    if not isinstance(value, str) or not re.fullmatch('[a-f0-9]{64}', value):
        raise ValueError('Invalid cutover fingerprint')


def load(raw, maximum=MAX_BYTES):
    if not isinstance(raw, bytes) or len(raw) > maximum or b'\x00' in raw:
        raise ValueError('Invalid bounded cutover inventory')
    return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_pairs)


def bounded_list(value, maximum):
    if not isinstance(value, list) or len(value) > maximum:
        raise ValueError('Unbounded cutover list')
    return value


def owner_map(rows):
    result = {}
    for row in bounded_list(rows, MAX_OWNERS):
        if not isinstance(row, dict):
            raise ValueError('Invalid owner summary')
        identity(row.get('owner'))
        if row['owner'] in result:
            raise ValueError('Duplicate cutover owner')
        result[row['owner']] = row
    return result


def bindings(data, owner, target, generation):
    keys(data, {'owner', 'generation', 'quota_mib', 'state', 'projects'})
    identity(data['owner'])
    identity(data['generation'])
    if data['owner'] != owner or data['generation'] != generation or data['state'] != 'ready' or type(data['quota_mib']) is not int or data['quota_mib'] != target:
        raise ValueError('Root target manifest mismatch')
    if not isinstance(data['projects'], dict) or len(data['projects']) > 100:
        raise ValueError('Unbounded project bindings')
    result = {}
    for project, binding in data['projects'].items():
        identity(project)
        keys(binding, {'uid', 'state'})
        uid = binding['uid']
        if binding['state'] != 'ready' or type(uid) is not int or not (uid == 1000 or 20000 <= uid <= 89999):
            raise ValueError('Invalid target project binding')
        result[project] = uid
    return result


def absence(raw, owner, summary, config):
    if not isinstance(raw, str):
        raise ValueError('Explicit root absence bytes required')
    encoded = raw.encode('utf-8')
    data = load(encoded, 4096)
    if json.dumps(data, separators=(',', ':'), ensure_ascii=False) != raw:
        raise ValueError('Noncanonical absence attestation')
    keys(data, {'format', 'owner', 'transaction', 'sourceConfigSha256', 'sourceQuotaMb', 'poolAbsent', 'manifestAbsent', 'bindingsAbsent'})
    identity(data['transaction'])
    source_quota = int(_POLICY.parse_policy(config.old_env.decode('utf-8'))['USER_STORAGE_MB'])
    if data['format'] != 'account-pool-absent-v1' or data['owner'] != owner or (summary['transaction'] is not None and data['transaction'] != summary['transaction']) or data['sourceConfigSha256'] != config.old_env_sha256 or type(data['sourceQuotaMb']) is not int or data['sourceQuotaMb'] != source_quota:
        raise ValueError('Absence attestation identity mismatch')
    if any(data[key] is not True for key in ('poolAbsent', 'manifestAbsent', 'bindingsAbsent')):
        raise ValueError('Explicit full absence attestation required')
    if hashlib.sha256(encoded).hexdigest() != summary['sourceAbsenceSha256']:
        raise ValueError('Absence fingerprint mismatch')


def validate_cutover(config_plan, root_inventory_json, db_summaries_json):
    try:
        if type(config_plan) is not ConfigPlan or config_plan != plan_quota_config(config_plan.old_env, config_plan.old_policy):
            raise ValueError('Untrusted configuration plan')
        source_config = _POLICY.parse_policy(config_plan.old_env.decode('utf-8'))
        target_config = _POLICY.parse_policy(config_plan.new_env.decode('utf-8'))
        target = int(target_config['USER_STORAGE_MB'])
        root, db = load(root_inventory_json), load(db_summaries_json)
        keys(root, {'format', 'complete', 'owners'})
        keys(db, {'format', 'complete', 'userIds', 'owners'})
        if root['format'] != 'quota-root-inventory-v1' or db['format'] != 'quota-db-summaries-v1' or root['complete'] is not True or db['complete'] is not True:
            raise ValueError('Explicit complete inventory assertions required')
        users = bounded_list(db['userIds'], MAX_OWNERS)
        for owner in users:
            identity(owner)
        if len(set(users)) != len(users):
            raise ValueError('Duplicate database user')
        root_owners, db_owners = owner_map(root['owners']), owner_map(db['owners'])
        if set(users) != set(root_owners) or set(users) != set(db_owners):
            raise ValueError('All-owner inventory mismatch')
        all_projects, all_requests, transactions = set(), set(), set()
        allocated = 0
        reserved_owners = 0
        for owner, summary in db_owners.items():
            keys(summary, SUMMARY_KEYS)
            unchanged = summary['kind'] in ('unchanged_allocated', 'unchanged_unallocated')
            if unchanged:
                if summary['planHash'] is not None or summary['transaction'] is not None:
                    raise ValueError('Unchanged owner must not fabricate a mutation plan')
            else:
                digest(summary['planHash'])
                identity(summary['transaction'])
                if summary['transaction'] in transactions:
                    raise ValueError('Duplicate owner transaction')
                transactions.add(summary['transaction'])
            digest(summary['sourceConfigSha256'])
            if summary['sourceConfigSha256'] != config_plan.old_env_sha256 or type(summary['sourceQuotaMb']) is not int or summary['sourceQuotaMb'] != (target if unchanged else int(source_config['USER_STORAGE_MB'])) or type(summary['targetQuotaMb']) is not int or summary['targetQuotaMb'] != target:
                raise ValueError('Source or target quota configuration mismatch')
            if not unchanged and summary['sourceQuotaMb'] <= target:
                raise ValueError('Mutation summary must describe a shrinking quota')
            entry = root_owners[owner]
            if summary['kind'] in ('allocated', 'unchanged_allocated'):
                keys(entry, {'owner', 'manifest'})
                identity(summary['targetGeneration'])
                if summary['sourceAbsenceSha256'] is not None:
                    raise ValueError('Allocated owner has absence attestation')
                expected = bindings(entry['manifest'], owner, target, summary['targetGeneration'])
                allocated += 1
            elif summary['kind'] in ('unallocated', 'unchanged_unallocated'):
                keys(entry, {'owner', 'absenceRaw'})
                if summary['targetGeneration'] is not None:
                    raise ValueError('Unallocated owner has generation')
                digest(summary['sourceAbsenceSha256'])
                absence(entry['absenceRaw'], owner, summary, config_plan)
                expected = {}
            else:
                raise ValueError('Unsupported owner kind')
            actual = {}
            for project in bounded_list(summary['projects'], 100):
                keys(project, {'id', 'uid', 'storageMb'})
                identity(project['id'])
                if project['id'] in all_projects or type(project['uid']) is not int or type(project['storageMb']) is not int or project['storageMb'] != target:
                    raise ValueError('Project quota or identity mismatch')
                actual[project['id']] = project['uid']
                all_projects.add(project['id'])
            if actual != expected:
                raise ValueError('Project UUID or UID bindings mismatch')
            if summary['kind'] == 'unallocated' and summary['approvedReservations']:
                reserved_owners += 1
            if summary['kind'] == 'unchanged_unallocated' and summary['approvedReservations'] != []:
                raise ValueError('Unallocated reservations require an explicit reconciliation plan')
            for reservation in bounded_list(summary['approvedReservations'], 1000):
                keys(reservation, {'id', 'reservedStorageMb'})
                identity(reservation['id'])
                if reservation['id'] in all_requests or type(reservation['reservedStorageMb']) is not int or reservation['reservedStorageMb'] != target:
                    raise ValueError('Approved reservation quota mismatch')
                all_requests.add(reservation['id'])
        declared = allocated * target
        reserved = reserved_owners * target
        committed = declared + reserved
        if committed > int(target_config['PLATFORM_STORAGE_MB']):
            raise ValueError('Declared images and reserved owners exceed target platform budget')
        return CutoverSummary(len(users), allocated, len(users) - allocated, len(all_projects), len(all_requests), declared, reserved_owners, reserved, committed,
                              hashlib.sha256(root_inventory_json).hexdigest(), hashlib.sha256(db_summaries_json).hexdigest(),
                              config_plan.new_env_sha256, config_plan.new_policy_sha256)
    except (ValueError, TypeError, UnicodeError, RecursionError, KeyError):
        raise ValueError('Quota cutover consistency refused; inspect bounded complete inventories privately') from None
