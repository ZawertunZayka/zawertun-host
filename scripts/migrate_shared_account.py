#!/usr/bin/env python3
"""Offline, explicitly approved single-project account migration.

Never formats/resizes images. Stop the complete platform first. A durable
pending journal fences broker startup until an explicit commit or rollback.
Intermediate errors retain the journal and all data for recovery.
"""
import argparse,base64,contextlib,fcntl,json,os,pathlib,stat,subprocess,sys,uuid
from shared_account_storage import SharedAccountStorage,PoolRecoveryRequired,identity,regular,sync_directory,tree_sha,MIB
from storage import mount_image

def run(args):return subprocess.run(args,check=True,capture_output=True,text=True,timeout=30).stdout.strip()
def require_offline(service='zawertun-storage.service'):
 if os.geteuid()!=0:raise PermissionError('Root required')
 result=subprocess.run(['systemctl','is-active',service],capture_output=True,text=True,timeout=10)
 if result.returncode not in (3,4) or result.stdout.strip() not in ('inactive','failed','unknown'):raise PoolRecoveryRequired('Stop storage broker before migration')
 docker=subprocess.run(['systemctl','is-active','docker.service'],capture_output=True,text=True,timeout=10)
 if docker.returncode==0 and docker.stdout.strip()=='active':
  if run(['docker','ps','-q']):raise PoolRecoveryRequired('Stop all Docker containers before offline migration')
 elif docker.returncode==3 and docker.stdout.strip() in ('inactive','failed'):
  # Never contact docker.sock while dockerd is down: socket activation can
  # restart Docker and its storage dependency during filesystem migration.
  # containerd's moby task inventory also detects Docker live-restore tasks.
  if run(['ctr','-n','moby','tasks','list','-q']):raise PoolRecoveryRequired('Docker live-restore tasks remain active')
 else:raise PoolRecoveryRequired('Docker service state is unknown or transitioning')
 # A lingering docker cgroup scope is an independent fail-closed signal,
 # including tasks that have not yet disappeared from systemd accounting.
 if run(['systemctl','list-units','--type=scope','--state=active','--no-legend','--plain','docker-*.scope']):raise PoolRecoveryRequired('Active Docker scopes remain')
@contextlib.contextmanager
def service_lock(engine):
 path=engine.base/'.storage-service.lock'
 fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,0o600)
 try:
  info=os.fstat(fd)
  if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600:raise PoolRecoveryRequired('Invalid service lock')
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  yield
 finally:os.close(fd)
def journal_path(engine):return engine.base/'.account-migration.pending'
def write_journal(engine,data,exclusive=False):
 path=journal_path(engine)
 if exclusive:
  fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  with os.fdopen(fd,'w') as stream:json.dump(data,stream);stream.flush();os.fsync(stream.fileno())
 else:
  temp=path.with_name('.account-migration.next')
  fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  with os.fdopen(fd,'w') as stream:json.dump(data,stream);stream.flush();os.fsync(stream.fileno())
  os.replace(temp,path)
 sync_directory(engine.base)
def read_journal(engine):
 path=journal_path(engine);info=regular(path)
 if info.st_size>262144:raise PoolRecoveryRequired('Invalid migration journal')
 data=json.loads(path.read_text())
 if not isinstance(data,dict) or set(data)!={'format','owner','project','generation','stage','phase','quota_mib','attrs','tree_sha256'} or data.get('format')!='single-project-account-v1':raise PoolRecoveryRequired('Invalid migration format')
 if type(data['quota_mib']) is not int or data['quota_mib']!=engine.max_quota:raise PoolRecoveryRequired('Migration quota policy changed')
 if not isinstance(data['tree_sha256'],str) or len(data['tree_sha256'])!=64 or any(c not in '0123456789abcdef' for c in data['tree_sha256']):raise PoolRecoveryRequired('Invalid migration fingerprint')
 values=data['attrs']
 if not isinstance(values,dict) or set(values)!={'uid','gid','mode','atime_ns','mtime_ns','xattrs'} or any(type(values[k]) is not int or values[k]<0 for k in ('uid','gid','mode','atime_ns','mtime_ns')) or values['mode']>0o7777 or not isinstance(values['xattrs'],dict):raise PoolRecoveryRequired('Invalid migration attributes')
 if not (values['uid']==1000 or 20000<=values['uid']<=89999):raise PoolRecoveryRequired('Invalid migration UID')
 for name in ('owner','project','generation'):identity(data[name])
 if data.get('stage')!='.migrating-'+data['generation']:raise PoolRecoveryRequired('Invalid stage')
 if data.get('phase') not in ('intent','prepared'):raise PoolRecoveryRequired('Invalid migration phase')
 return data
def attrs(path):
 info=path.lstat();values={}
 for key in os.listxattr(path,follow_symlinks=False):
  if key=='security.selinux':continue
  value=os.getxattr(path,key,follow_symlinks=False)
  values[key]=base64.b64encode(value).decode()
 if sum(len(k)+len(v) for k,v in values.items())>65536:raise PoolRecoveryRequired('Root attribute inventory too large')
 return {'uid':info.st_uid,'gid':info.st_gid,'mode':stat.S_IMODE(info.st_mode),'atime_ns':info.st_atime_ns,'mtime_ns':info.st_mtime_ns,'xattrs':values}
def apply_attrs(path,values):
 os.chown(path,values['uid'],values['gid']);os.chmod(path,values['mode'])
 for key in os.listxattr(path,follow_symlinks=False):
  if key!='security.selinux' and key not in values['xattrs']:os.removexattr(path,key,follow_symlinks=False)
 for key,value in values['xattrs'].items():os.setxattr(path,key,base64.b64decode(value,validate=True),follow_symlinks=False)
 os.utime(path,ns=(values['atime_ns'],values['mtime_ns']),follow_symlinks=False)
def check_legacy(engine,owner,project):
 identity(owner);identity(project)
 if list((engine.base/'account-meta').glob('*.json')) or list((engine.base/'account-images').glob('*.img')):raise PoolRecoveryRequired('Migrate only an otherwise legacy installation')
 images=list((engine.base/'images').glob('*.img'))
 # This first migrator cannot infer ownership from image filenames. Exactly
 # one image globally is required; broader migrations need a DB manifest.
 image=engine.base/'images'/(project+'.img')
 if images!=[image]:raise PoolRecoveryRequired('Single legacy project installation required')
 size=regular(image).st_size
 if size!=engine.max_quota*MIB:raise PoolRecoveryRequired('Legacy image quota differs; no automatic resize')
 target=engine.base/'projects'/project
 result=run(['findmnt','-nro','SOURCE,FSTYPE,FSROOT','--mountpoint',str(target)]).split()
 if len(result)!=3 or result[1:]!=['ext4','/'] or not result[0].startswith('/dev/loop'):raise PoolRecoveryRequired('Legacy root mount identity mismatch')
 if run(['losetup','-nO','BACK-FILE',result[0]])!=str(image):raise PoolRecoveryRequired('Legacy backing identity mismatch')
 for path in (engine.image(owner),engine.pool(owner),engine.metadata_path(owner)):
  if path.exists() or path.is_symlink():raise PoolRecoveryRequired('Account destination already exists')
 info=target.stat()
 if not (info.st_uid==1000 or 20000<=info.st_uid<=89999):raise PoolRecoveryRequired('Unsupported legacy project UID')
 usage=os.statvfs(target)
 if usage.f_bavail*usage.f_frsize<1024*1024 or usage.f_favail<4:raise PoolRecoveryRequired('Legacy filesystem needs migration metadata headroom')
 return image,target

def prepare(engine,owner,project):
 with engine.locked():
  image,target=check_legacy(engine,owner,project)
  generation=str(uuid.uuid4());stage='.migrating-'+generation
  if (target/stage).exists() or (target/stage).is_symlink() or (target/project).exists() or (target/project).is_symlink():raise PoolRecoveryRequired('Migration destination collision')
  data={'format':'single-project-account-v1','owner':owner,'project':project,'generation':generation,'stage':stage,'phase':'intent','quota_mib':engine.max_quota,'attrs':attrs(target),'tree_sha256':tree_sha(target)}
  write_journal(engine,data,exclusive=True)
  run(['umount','--',str(target)])
  os.rename(image,engine.image(owner));sync_directory(image.parent);sync_directory(engine.image(owner).parent)
  pool=engine.pool(owner);pool.mkdir(mode=0o700);sync_directory(pool.parent)
  mount_image(engine.image(owner),pool,noatime=True)
  leaf=pool/stage;leaf.mkdir(mode=0o700)
  for entry in list(pool.iterdir()):
   if entry.name!=stage:os.rename(entry,leaf/entry.name)
  sync_directory(leaf);sync_directory(pool)
  apply_attrs(leaf,data['attrs']);os.rename(leaf,pool/project);os.chown(pool,0,0);os.chmod(pool,0o700);sync_directory(pool)
  if tree_sha(pool/project)!=data['tree_sha256']:raise PoolRecoveryRequired('Migrated content fingerprint mismatch')
  manifest={'owner':owner,'generation':generation,'quota_mib':engine.max_quota,'state':'ready','projects':{project:{'uid':data['attrs']['uid'],'state':'ready'}}}
  engine.verify_pool(manifest)
  run(['mount','--bind',str(pool/project),str(target)]);run(['mount','-o','remount,bind,nodev,nosuid,noexec,noatime',str(target)])
  engine.verify_binding(pool/project,target,data['attrs']['uid']);engine.save(manifest)
  data['phase']='prepared';write_journal(engine,data)
 return {'prepared':True,'committed':False}

def finish_journal(engine,data,outcome):
 audit=engine.base/'account-migrations';audit.mkdir(mode=0o700,exist_ok=True)
 info=audit.lstat()
 if not stat.S_ISDIR(info.st_mode) or info.st_uid!=0 or info.st_mode&0o077:raise PoolRecoveryRequired('Invalid migration audit directory')
 destination=audit/(data['generation']+'.'+outcome+'.json')
 if destination.exists() or destination.is_symlink():raise PoolRecoveryRequired('Migration audit collision')
 os.rename(journal_path(engine),destination);sync_directory(audit);sync_directory(engine.base)
def commit(engine):
 with engine.locked():
  data=read_journal(engine)
  if data['phase']!='prepared':raise PoolRecoveryRequired('Incomplete migration cannot commit')
  manifest=engine.read(data['owner'])
  if manifest['generation']!=data['generation']:raise PoolRecoveryRequired('Migration generation changed')
  engine.verify_pool(manifest);target,uid=engine.resolve_project(data['owner'],data['project'])
  if tree_sha(target)!=data['tree_sha256']:raise PoolRecoveryRequired('Files changed before publication')
  finish_journal(engine,data,'committed')
 return {'committed':True}
def rollback(engine):
 with engine.locked():
  data=read_journal(engine);owner=data['owner'];project=data['project'];target=engine.base/'projects'/project
  legacy=engine.base/'images'/(project+'.img');image=engine.image(owner);pool=engine.pool(owner)
  if legacy.exists():
   if image.exists():raise PoolRecoveryRequired('Ambiguous image identity')
   if not os.path.ismount(target):mount_image(legacy,target)
   if tree_sha(target)!=data['tree_sha256']:raise PoolRecoveryRequired('Original tree verification failed')
  else:
   regular(image)
   if os.path.ismount(target):run(['umount','--',str(target)])
   if not pool.exists():pool.mkdir(mode=0o700);sync_directory(pool.parent)
   if not os.path.ismount(pool):mount_image(image,pool,noatime=True)
   candidates=[p for p in (pool/data['stage'],pool/project) if p.exists()]
   if len(candidates)>1:raise PoolRecoveryRequired('Ambiguous migration leaf')
   if candidates:
    leaf=candidates[0]
    if leaf.is_symlink() or not leaf.is_dir():raise PoolRecoveryRequired('Invalid migration leaf')
    for entry in list(leaf.iterdir()):
     dest=pool/entry.name
     if dest.exists() or dest.is_symlink():raise PoolRecoveryRequired('Rollback collision; retain both copies')
     os.rename(entry,dest)
    leaf.rmdir()
   apply_attrs(pool,data['attrs']);sync_directory(pool)
   if tree_sha(pool)!=data['tree_sha256']:raise PoolRecoveryRequired('Rollback content fingerprint mismatch')
   run(['umount','--',str(pool)]);pool.rmdir();sync_directory(pool.parent)
   os.rename(image,legacy);sync_directory(image.parent);sync_directory(legacy.parent);mount_image(legacy,target)
  meta=engine.metadata_path(owner)
  if meta.exists():
   manifest=engine.read(owner)
   if manifest['generation']!=data['generation']:raise PoolRecoveryRequired('Refusing to remove unrelated manifest')
   meta.unlink();sync_directory(meta.parent)
  finish_journal(engine,data,'rolled-back')
 return {'rolled_back':True}
def main():
 parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('action',choices=['prepare','commit','rollback']);parser.add_argument('--base',required=True);parser.add_argument('--owner');parser.add_argument('--project');parser.add_argument('--quota-mib',type=int,default=1200);parser.add_argument('--offline-maintenance-approved',action='store_true');args=parser.parse_args()
 if not args.offline_maintenance_approved:parser.error('Explicit --offline-maintenance-approved required')
 if args.action=='prepare':identity(args.owner);identity(args.project)
 require_offline();engine=SharedAccountStorage(args.base,max_quota_mib=args.quota_mib)
 with service_lock(engine):
  result=prepare(engine,args.owner,args.project) if args.action=='prepare' else commit(engine) if args.action=='commit' else rollback(engine)
 print(json.dumps(result))
if __name__=='__main__':
 try:main()
 except Exception as error:
  # Paths and root inventories can be private; retain journal, emit no data.
  print('Migration refused or interrupted: '+type(error).__name__+'. Keep maintenance mode and inspect private journal.',file=sys.stderr);sys.exit(1)
