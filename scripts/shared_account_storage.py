#!/usr/bin/env python3
"""Experimental hard account pools. Not connected to the public broker yet.

Trusted root assembly supplies policy/identities; never expose filesystem paths
or policy values directly to tenants. Legacy images require a separate migrator.
"""
import contextlib,fcntl,json,os,pathlib,re,shutil,stat,subprocess,tempfile,uuid
from storage import create_image,mount_image
MIB=1024**2
class PoolRecoveryRequired(RuntimeError): pass

def identity(value):
 if not isinstance(value,str) or str(uuid.UUID(value))!=value or uuid.UUID(value).int==0:raise ValueError('Invalid storage identity')
 return value

def directory(path):
 info=path.lstat()
 if not stat.S_ISDIR(info.st_mode) or info.st_uid!=os.geteuid() or info.st_mode&0o022:raise PoolRecoveryRequired('Untrusted pool directory')
 return path

def sync_directory(path):
 fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:os.fsync(fd)
 finally:os.close(fd)

def regular(path):
 info=path.lstat()
 if not stat.S_ISREG(info.st_mode) or info.st_uid!=os.geteuid() or info.st_nlink!=1 or info.st_mode&0o077:raise PoolRecoveryRequired('Untrusted pool file')
 return info

class SharedAccountStorage:
 def __init__(self,base,*,global_limit_mib=122880,free_reserve_mib=5120,max_quota_mib=1200,max_projects=5):
  self.base=pathlib.Path(base)
  if not self.base.is_absolute() or self.base.resolve()!=self.base:raise ValueError('Canonical storage root required')
  if not all(type(v) is int for v in (global_limit_mib,free_reserve_mib,max_quota_mib,max_projects)) or not 64<=max_quota_mib<=122880 or not 1<=max_projects<=100 or global_limit_mib<max_quota_mib or free_reserve_mib<1:raise ValueError('Invalid shared pool policy')
  self.limit=global_limit_mib*MIB;self.reserve=free_reserve_mib*MIB;self.max_quota=max_quota_mib;self.max_projects=max_projects
 @contextlib.contextmanager
 def locked(self):
  if os.geteuid()!=0:raise PermissionError('Root storage assembly required')
  directory(self.base)
  for name in ('account-images','account-meta','accounts','projects'):
   path=self.base/name;path.mkdir(mode=0o700,exist_ok=True);directory(path)
  legacy=self.base/'images'
  if legacy.exists() or legacy.is_symlink():directory(legacy)
  sync_directory(self.base)
  path=self.base/'account-meta'/'.writer.lock'
  fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,0o600)
  try:
   info=os.fstat(fd)
   if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_nlink!=1 or info.st_mode&0o777!=0o600:raise PoolRecoveryRequired('Invalid pool lock')
   fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
   yield
  finally:os.close(fd)
 def metadata_path(self,owner):return self.base/'account-meta'/(identity(owner)+'.json')
 def read(self,owner):
  path=self.metadata_path(owner)
  fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
  try:
   info=os.fstat(fd)
   if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_nlink!=1 or info.st_mode&0o777!=0o600 or info.st_size>65536:raise PoolRecoveryRequired('Invalid pool metadata')
   with os.fdopen(fd,'rb',closefd=False) as source:data=json.load(source)
  finally:os.close(fd)
  if set(data)!={'owner','generation','quota_mib','state','projects'} or data['owner']!=identity(owner) or identity(data['generation'])!=data['generation'] or data['state']!='ready' or type(data['quota_mib']) is not int or not 64<=data['quota_mib']<=122880 or not isinstance(data['projects'],dict) or len(data['projects'])>100:raise PoolRecoveryRequired('Pool reconciliation required')
  for project,value in data['projects'].items():
   identity(project)
   if not isinstance(value,dict) or set(value)!={'uid','state'} or value['state']!='ready' or type(value['uid']) is not int or not (value['uid']==1000 or 20000<=value['uid']<=89999):raise PoolRecoveryRequired('Project binding reconciliation required')
  return data
 def save(self,data):
  path=self.metadata_path(data['owner']);fd,temp=tempfile.mkstemp(prefix='.pool-',dir=path.parent)
  try:
   with os.fdopen(fd,'w') as out:json.dump(data,out,separators=(',',':'));out.flush();os.fsync(out.fileno())
   os.replace(temp,path)
   d=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
   try:os.fsync(d)
   finally:os.close(d)
  finally:
   if os.path.exists(temp):os.unlink(temp)
 def image(self,owner):return self.base/'account-images'/(identity(owner)+'.img')
 def pool(self,owner):return self.base/'accounts'/identity(owner)
 def verify_pool(self,data):
  image=self.image(data['owner']);pool=self.pool(data['owner'])
  if regular(image).st_size!=data['quota_mib']*MIB:raise PoolRecoveryRequired('Pool capacity drift')
  directory(pool)
  result=subprocess.run(['findmnt','-nro','SOURCE,FSTYPE,OPTIONS','--mountpoint',str(pool)],check=True,capture_output=True,text=True,timeout=10).stdout.split()
  if len(result)!=3 or not re.fullmatch(r'/dev/loop[0-9]+',result[0]) or result[1]!='ext4' or not {'rw','nodev','nosuid','noexec'}.issubset(set(result[2].split(','))):raise PoolRecoveryRequired('Pool filesystem identity mismatch')
  backing=subprocess.run(['losetup','-nO','BACK-FILE',result[0]],check=True,capture_output=True,text=True,timeout=10).stdout.strip()
  if backing!=str(image):raise PoolRecoveryRequired('Pool backing identity mismatch')
  return pool
 def allocate_account(self,owner,quota_mib):
  identity(owner)
  if type(quota_mib) is not int or not 64<=quota_mib<=self.max_quota:raise ValueError('Invalid account quota')
  with self.locked():
   meta=self.metadata_path(owner)
   if meta.exists() or meta.is_symlink():
    data=self.read(owner)
    if data['quota_mib']!=quota_mib:raise PoolRecoveryRequired('Quota change requires migration')
    self.verify_pool(data);return data['generation']
   image=self.image(owner);pool=self.pool(owner)
   if image.exists() or image.is_symlink() or pool.exists() or pool.is_symlink():raise PoolRecoveryRequired('Unclaimed account storage')
   reserved=sum(regular(p).st_size for name in ('images','account-images') for p in (self.base/name).glob('*.img'))
   if reserved+quota_mib*MIB>self.limit or shutil.disk_usage(self.base).free<quota_mib*MIB+self.reserve:raise OSError('Account pool disk budget reached')
   data={'owner':owner,'generation':str(uuid.uuid4()),'quota_mib':quota_mib,'state':'pending','projects':{}}
   self.save(data)
   create_image(image,quota_mib*MIB)
   os.chmod(image,0o600)
   fd=os.open(image,os.O_RDONLY|os.O_NOFOLLOW)
   try:os.fsync(fd)
   finally:os.close(fd)
   sync_directory(image.parent)
   pool.mkdir(mode=0o700);sync_directory(pool.parent);mount_image(image,pool);os.chmod(pool,0o700);sync_directory(pool)
   data['state']='ready';self.verify_pool(data);self.save(data);return data['generation']
 def attach_project(self,owner,project,uid,*,generation):
  identity(owner);identity(project);identity(generation)
  if type(uid) is not int or not (uid==1000 or 20000<=uid<=89999):raise ValueError('Invalid project UID')
  with self.locked():
   data=self.read(owner)
   if data['generation']!=generation:raise PoolRecoveryRequired('Pool generation changed')
   pool=self.verify_pool(data);target=self.base/'projects'/project;source=pool/project
   if project in data['projects']:
    if data['projects'][project]['uid']!=uid:raise PoolRecoveryRequired('Project UID drift')
    self.verify_binding(source,target,uid);return
   if len(data['projects'])>=self.max_projects:raise ValueError('Account project limit reached')
   if target.exists() or target.is_symlink() or source.exists() or source.is_symlink() or (self.base/'images'/(project+'.img')).exists() or (self.base/'images'/(project+'.img')).is_symlink():raise PoolRecoveryRequired('Legacy or unclaimed project requires migration')
   data['projects'][project]={'uid':uid,'state':'pending'};self.save(data)
   source.mkdir(mode=0o700);os.chown(source,uid,uid);sync_directory(source);sync_directory(pool)
   target.mkdir(mode=0o700);sync_directory(target.parent)
   subprocess.run(['mount','--bind',str(source),str(target)],check=True,timeout=10)
   subprocess.run(['mount','-o','remount,bind,nodev,nosuid,noexec',str(target)],check=True,timeout=10)
   self.verify_binding(source,target,uid)
   data['projects'][project]['state']='ready';self.save(data)
 def verify_binding(self,source,target,uid):
  a=source.lstat();b=target.lstat()
  if not stat.S_ISDIR(a.st_mode) or not stat.S_ISDIR(b.st_mode) or a.st_uid!=uid or (a.st_dev,a.st_ino)!=(b.st_dev,b.st_ino) or not os.path.ismount(target):raise PoolRecoveryRequired('Project bind identity mismatch')
  flags=subprocess.run(['findmnt','-nro','FSTYPE,OPTIONS','--mountpoint',str(target)],check=True,capture_output=True,text=True,timeout=10).stdout.split()
  if len(flags)!=2 or flags[0]!='ext4' or not {'rw','nodev','nosuid','noexec'}.issubset(set(flags[1].split(','))):raise PoolRecoveryRequired('Project mount policy drift')
 def usage(self,owner):
  with self.locked():
   data=self.read(owner);pool=self.verify_pool(data);v=os.statvfs(pool)
   return {'quota_bytes':data['quota_mib']*MIB,'filesystem_bytes':v.f_blocks*v.f_frsize,'used_bytes':(v.f_blocks-v.f_bfree)*v.f_frsize,'available_bytes':v.f_bavail*v.f_frsize,'files_available':v.f_favail,'projects':len(data['projects'])}
 def restore_accounts(self):
  """Trusted boot assembly ONLY, before any runtime or consumer admission.

  Ready metadata reconstructs mounts, never creates new images or adopts legacy
  data. Pending/unknown state requires separate recovery; no cleanup is implied.
  """
  with self.locked():
   manifests=list((self.base/'account-meta').glob('*.json'))
   if len(manifests)>10000:raise PoolRecoveryRequired('Account inventory limit exceeded')
   for manifest in sorted(manifests):
    owner=identity(manifest.stem);data=self.read(owner);image=self.image(owner);pool=self.pool(owner)
    if regular(image).st_size!=data['quota_mib']*MIB:raise PoolRecoveryRequired('Pool capacity drift')
    if not pool.exists():pool.mkdir(mode=0o700);sync_directory(pool.parent)
    directory(pool);mount_image(image,pool);self.verify_pool(data)
    for project,value in data['projects'].items():
     source=pool/project;target=self.base/'projects'/project;uid=value['uid']
     info=source.lstat()
     if not stat.S_ISDIR(info.st_mode) or info.st_uid!=uid:raise PoolRecoveryRequired('Project source identity drift')
     legacy=self.base/'images'/(project+'.img')
     if legacy.exists() or legacy.is_symlink():raise PoolRecoveryRequired('Legacy project requires migration')
     if os.path.ismount(target):self.verify_binding(source,target,uid);continue
     if not target.exists():target.mkdir(mode=0o700);sync_directory(target.parent)
     directory(target)
     if any(target.iterdir()):raise PoolRecoveryRequired('Refusing to hide existing project files')
     subprocess.run(['mount','--bind',str(source),str(target)],check=True,timeout=10)
     subprocess.run(['mount','-o','remount,bind,nodev,nosuid,noexec',str(target)],check=True,timeout=10)
     self.verify_binding(source,target,uid)
