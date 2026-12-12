#!/usr/bin/env python3
"""Disposable CI proof of a shared ext4 account cap; NOT a production migrator.

No existing platform paths, data or services are opened. This proves kernel
write accounting for different project UIDs, not complete PHP/SFTP integration.
"""
import errno, hashlib, os, pathlib, shutil, subprocess, sys, tempfile, uuid

MIB=1024**2

def require_lab():
    if (os.geteuid()!=0 or os.environ.get('GITHUB_ACTIONS')!='true'
        or os.environ.get('CI')!='true' or os.environ.get('RUNNER_ENVIRONMENT')!='github-hosted'
        or os.environ.get('ZAWERTUN_DISPOSABLE_SHARED_STORAGE_TEST')!='1'):
        raise SystemExit('Refusing shared-storage lab outside opted-in disposable CI')
    for tool in ('mount','umount','mkfs.ext4','losetup','fsfreeze'):
        if shutil.which(tool) is None: raise SystemExit('Shared-storage lab tool unavailable')

def command(*args):
    subprocess.run(args,check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)

WRITER=r'''
import errno,os,sys
fd,uid,mib,fill=map(int,sys.argv[1:])
os.fchdir(fd)
os.setgroups([]);os.setgid(uid);os.setuid(uid)
chunk=b'x'*1048576
out=os.open('payload',os.O_WRONLY|os.O_CREAT|os.O_APPEND|os.O_NOFOLLOW,0o600)
written=0
try:
 for _ in range(mib):
  part=memoryview(chunk)
  while part:
   size=os.write(out,part);written+=size;part=part[size:]
 os.fsync(out)
except OSError as error:
 if error.errno!=errno.ENOSPC or not fill: raise
 print('POOL_ENOSPC_CONFIRMED')
else:
 if fill: raise RuntimeError('shared account cap was not enforced')
finally: os.close(out)
'''

def write_project(project,uid,mib,fill=False):
    fd=os.open(project,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        result=subprocess.run([sys.executable,'-c',WRITER,str(fd),str(uid),str(mib),str(int(fill))],
                              pass_fds=(fd,),capture_output=True,timeout=90)
        if result.returncode: raise RuntimeError('unprivileged shared-pool write failed')
        if fill and result.stdout.strip()!=b'POOL_ENOSPC_CONFIRMED':
            raise RuntimeError('missing kernel quota refusal')
    finally: os.close(fd)

def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda:source.read(MIB),b''):h.update(chunk)
    return h.hexdigest()

def main():
    require_lab()
    sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
    from shared_account_storage import SharedAccountStorage,PoolRecoveryRequired
    os.umask(0o077)
    root=pathlib.Path(tempfile.mkdtemp(prefix='zh-shared-account-lab-'))
    # Explicit legacy capacity: preserve the 1 GiB + 10 MiB shared-pool scenario
    # independently of the smaller default for newly provisioned accounts.
    engine=SharedAccountStorage(root,global_limit_mib=1300,free_reserve_mib=1,max_quota_mib=1200)
    owners=[str(uuid.uuid4()),str(uuid.uuid4())]
    projects=[str(uuid.uuid4()) for _ in range(3)]
    try:
        generations={owners[0]:engine.allocate_account(owners[0],1200),owners[1]:engine.allocate_account(owners[1],64)}
        for owner,project,uid in [(owners[0],projects[0],23001),(owners[0],projects[1],23002),(owners[1],projects[2],23003)]:
            engine.attach_project(owner,project,uid,generation=generations[owner])
            engine.attach_project(owner,project,uid,generation=generations[owner]) # exact idempotent retry
        try:engine.attach_project(owners[1],projects[0],23001,generation=generations[owners[1]])
        except PoolRecoveryRequired:pass
        else:raise RuntimeError('cross-account project adoption was accepted')
        try:engine.attach_project(owners[0],str(uuid.uuid4()),23001,generation=str(uuid.uuid4()))
        except PoolRecoveryRequired:pass
        else:raise RuntimeError('stale pool generation was accepted')
        excess_owner=str(uuid.uuid4())
        try:engine.allocate_account(excess_owner,64)
        except OSError:pass
        else:raise RuntimeError('global account image budget was exceeded')
        if engine.image(excess_owner).exists() or engine.metadata_path(excess_owner).exists():raise RuntimeError('denied pool allocation left a reservation')
        targets=[root/'projects'/project for project in projects]
        if targets[0].stat().st_dev!=targets[1].stat().st_dev or targets[0].stat().st_dev==targets[2].stat().st_dev:
            raise RuntimeError('account filesystem isolation mismatch')
        write_project(targets[0],23001,1024)
        write_project(targets[1],23002,10)
        if (targets[0]/'payload').stat().st_size!=1024*MIB or (targets[1]/'payload').stat().st_size!=10*MIB:
            raise RuntimeError('unequal project usage mismatch')
        original=digest(targets[1]/'payload')
        write_project(targets[0],23001,1201,fill=True)
        if digest(targets[1]/'payload')!=original:raise RuntimeError('sibling project data changed')
        write_project(targets[2],23003,1)
        usage=engine.usage(owners[0])
        if usage['projects']!=2 or usage['quota_bytes']!=1200*MIB or usage['available_bytes']>MIB:raise RuntimeError('shared account usage mismatch')
        # No writer remains. Reconstruct exclusively from persisted metadata in
        # a fresh process after real unmounts; this is not a host reboot test.
        for target in targets:command('umount',str(target))
        for owner in owners:command('umount',str(engine.pool(owner)))
        restore="from shared_account_storage import SharedAccountStorage;import sys;SharedAccountStorage(sys.argv[1],global_limit_mib=1300,free_reserve_mib=1).restore_accounts()"
        env=dict(os.environ,PYTHONPATH=str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
        subprocess.run([sys.executable,'-c',restore,str(root)],env=env,check=True,timeout=30)
        if digest(targets[1]/'payload')!=original or (targets[0]/'payload').stat().st_size<1024*MIB:raise RuntimeError('restored account content mismatch')
        # Durable freeze journal recovers a killed snapshot writer, including
        # the crash window before FIFREEZE. No user operation remains in this lab.
        with engine.locked():engine.mark_freeze(engine.read(owners[1]))
        command('fsfreeze','--freeze',str(engine.pool(owners[1])))
        subprocess.run([sys.executable,'-c',restore,str(root)],env=env,check=True,timeout=30)
        write_project(targets[2],23003,1)
        if (targets[2]/'payload').stat().st_size!=2*MIB:raise RuntimeError('interrupted snapshot remained frozen')
        engine.remove_project(owners[0],projects[0],archive=True)
        engine.remove_project(owners[0],projects[0],archive=True) # lost-ACK retry
        if digest(targets[1]/'payload')!=original:raise RuntimeError('project archive changed sibling data')
        if engine.usage(owners[0])['projects']!=1:raise RuntimeError('deleted project still consumes a slot')
        archived=root/'account-archives'/(projects[0]+'.img')
        snapshot=root/'snapshot-check';snapshot.mkdir(mode=0o700)
        command('mount','-o','loop,ro,noload,nodev,nosuid,noexec',str(archived),str(snapshot))
        if (snapshot/projects[0]/'payload').stat().st_size<1024*MIB:raise RuntimeError('archived project content missing')
        command('umount',str(snapshot))
        engine.remove_project(owners[0],projects[1],archive=False)
        if engine.usage(owners[0])['projects']!=0:raise RuntimeError('discard did not free project slot')
        engine.release_account(owners[0]);engine.release_account(owners[0])
        if engine.image(owners[0]).exists() or engine.metadata_path(owners[0]).exists():raise RuntimeError('deleted account retains active pool')
        if not archived.exists() or (targets[2]/'payload').stat().st_size!=2*MIB:raise RuntimeError('account release changed archive or another owner')
        print('shared_pool_verified=1 unequal_usage=1GiB+10MiB kernel_enospc=true separate_account_writable=true remount_restore=true production_ready=false')
    finally:
        failed=False
        # Also catches mounts created before an interrupted operation returned.
        targets=[line.split()[4] for line in pathlib.Path('/proc/self/mountinfo').read_text().splitlines() if line.split()[4].startswith(str(root)+'/')]
        for target in sorted(targets,key=lambda p:(0 if p.startswith(str(root/'projects')+'/') else 1,-p.count('/'))):
            try:command('umount',target)
            except Exception:failed=True
        if failed:raise RuntimeError('lab mounts retained; refusing recursive cleanup')
        shutil.rmtree(root)

if __name__=='__main__': main()
