#!/usr/bin/env python3
"""Disposable CI proof of a shared ext4 account cap; NOT a production migrator.

No existing platform paths, data or services are opened. This proves kernel
write accounting for different project UIDs, not complete PHP/SFTP integration.
"""
import errno, hashlib, os, pathlib, shutil, subprocess, sys, tempfile

MIB=1024**2

def require_lab():
    if (os.geteuid()!=0 or os.environ.get('GITHUB_ACTIONS')!='true'
        or os.environ.get('CI')!='true' or os.environ.get('RUNNER_ENVIRONMENT')!='github-hosted'
        or os.environ.get('ZAWERTUN_DISPOSABLE_SHARED_STORAGE_TEST')!='1'):
        raise SystemExit('Refusing shared-storage lab outside opted-in disposable CI')
    for tool in ('mount','umount','mkfs.ext4','losetup'):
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
    from storage import create_image
    os.umask(0o077)
    root=pathlib.Path(tempfile.mkdtemp(prefix='zh-shared-account-lab-'))
    mounted=[]
    try:
        pools=[]
        for name,size in [('account-a',1200),('account-b',64)]:
            image=root/(name+'.img');pool=root/name;pool.mkdir(mode=0o700)
            create_image(image,size*MIB)
            command('mount','-o','loop,nodev,nosuid,noexec',str(image),str(pool));mounted.append(pool)
            os.chmod(pool,0o700);pools.append(pool)
        targets=[]
        for name,pool,uid in [('big',pools[0],23001),('small',pools[0],23002),('other',pools[1],23003)]:
            source=pool/name;source.mkdir(mode=0o700);os.chown(source,uid,uid)
            target=root/('bind-'+name);target.mkdir(mode=0o700)
            command('mount','--bind',str(source),str(target));mounted.append(target)
            command('mount','-o','remount,bind,nodev,nosuid,noexec',str(target))
            if (source.stat().st_dev,source.stat().st_ino)!=(target.stat().st_dev,target.stat().st_ino):
                raise RuntimeError('project bind identity mismatch')
            targets.append(target)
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
        print('shared_pool_verified=1 unequal_usage=1GiB+10MiB kernel_enospc=true separate_account_writable=true production_ready=false')
    finally:
        failed=False
        for target in reversed(mounted):
            try:command('umount',str(target))
            except Exception:failed=True
        if failed:raise RuntimeError('lab mounts retained; refusing recursive cleanup')
        shutil.rmtree(root)

if __name__=='__main__': main()
