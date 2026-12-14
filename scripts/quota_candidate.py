#!/usr/bin/env python3
"""Stage a single unmounted 512 MiB candidate in a fresh private directory."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile

from quota_config_plan import _POLICY
from quota_resize_trial import INVENTORY, MIB, TARGET

STAGING = Path('/opt/zh-releases')
WORKER = Path(__file__).with_name('quota_resize_trial.py')


def verify(output, report):
    info = os.fstat(output.fileno())
    if (info.st_size != TARGET or info.st_nlink != 1 or stat.S_IMODE(info.st_mode) != 0o600
            or info.st_uid != os.geteuid() or not stat.S_ISREG(info.st_mode)):
        raise ValueError('Untrusted candidate')
    if (report.get('inventory') != INVENTORY or report['target_mib'] != TARGET // MIB or report['image_rollback_verified'] is not True
            or not re.fullmatch('[a-f0-9]{64}', report['source_sha256'])
            or type(report['entries_verified']) is not int or type(report['source_mib']) is not int):
        raise ValueError('Invalid worker output')
    output.seek(0)
    digest = hashlib.sha256()
    for chunk in iter(lambda: output.read(MIB), b''):
        digest.update(chunk)
    if digest.hexdigest() != report['candidate_sha256'] or os.fstat(output.fileno()).st_ctime_ns != info.st_ctime_ns:
        raise ValueError('Read-back failed')
    return {key: report[key] for key in ('inventory', 'source_sha256', 'candidate_sha256', 'source_mib',
                                         'target_mib', 'entries_verified', 'image_rollback_verified')}


def stage(kind, digest, *, source_fd=0):
    if os.geteuid() != 0 or kind not in ('backup', 'image') or not re.fullmatch('[a-f0-9]{64}', digest):
        raise ValueError('Invalid staging request')
    source = os.fstat(source_fd)
    if not stat.S_ISREG(source.st_mode) or os.lseek(source_fd, 0, os.SEEK_CUR) != 0:
        raise ValueError('A regular input file is required')
    if fcntl.fcntl(source_fd, fcntl.F_GETFL) & os.O_ACCMODE != os.O_RDONLY:
        raise ValueError('Read-only source required')
    parent = _POLICY.protected_parent(STAGING / 'candidate')
    try:
        if stat.S_IMODE(os.fstat(parent).st_mode) != 0o700 or shutil.disk_usage(STAGING).free < TARGET + 5120*MIB:
            raise ValueError('Private staging and disk reserve required')
        directory = Path(tempfile.mkdtemp(dir=STAGING, prefix='quota-candidate-'))
        os.fsync(parent)
    finally:
        os.close(parent)
    work = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        properties = ('DynamicUser=yes', 'PrivateTmp=yes', 'PrivateDevices=yes', 'PrivateNetwork=yes',
                      'NoNewPrivileges=yes', 'ProtectSystem=strict', 'ProtectHome=yes', 'CPUQuota=50%',
                      'IOWeight=10', 'Nice=15', 'MemoryMax=384M', 'TasksMax=10', 'RuntimeMaxSec=480',
                      'LimitFSIZE=4G', 'UMask=0077', 'CapabilityBoundingSet=')
        command = ['/usr/bin/systemd-run', '--quiet', '--collect', '--wait', '--pipe', '--unit=zh-quota-candidate.service']
        for prop in properties:
            command.extend(['-p', prop])
        command.extend(['/usr/bin/python3', '-I', '-c', WORKER.read_text(), '--from-' + kind, digest])
        flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW
        with os.fdopen(os.open('partial', flags, 0o600, dir_fd=work), 'w+b') as output:
            result = subprocess.run(command, stdin=source_fd, stdout=output, stderr=subprocess.PIPE, timeout=510)
            if result.returncode:
                raise ValueError('Isolated preparation failed')
            report = verify(output, json.loads(result.stderr))
            if source.st_ctime_ns != os.fstat(source_fd).st_ctime_ns or (kind == 'image' and report['source_sha256'] != digest):
                raise ValueError('Input changed')
            os.fsync(output.fileno())
        report.update(input_kind=kind, input_sha256=digest, ready_for_migration=False)
        with os.fdopen(os.open('report.json', flags, 0o600, dir_fd=work), 'w') as stream:
            json.dump(report, stream, sort_keys=True)
            stream.flush()
            os.fsync(stream.fileno())
        os.fsync(work)
        os.rename('partial', 'candidate.img', src_dir_fd=work, dst_dir_fd=work)
        os.fsync(work)
        return dict(staging=directory.name, read_back=True, **{k: v for k, v in report.items() if not k.endswith('sha256')})
    finally:
        os.close(work)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('kind', choices=('backup', 'image'))
    parser.add_argument('digest')
    try:
        print(json.dumps(stage(**vars(parser.parse_args()))))
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        sys.exit('Candidate preparation refused. Keep any partial staging files isolated.')
