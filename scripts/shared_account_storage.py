#!/usr/bin/env python3
"""Hard account pools shared by projects of the same owner.

Trusted root assembly supplies policy/identities; never expose filesystem paths
or policy values directly to tenants. Legacy images require a separate migrator.
"""
import contextlib,errno,fcntl,hashlib,json,os,pathlib,re,shutil,stat,subprocess,tempfile,uuid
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
 def __init__(self,base,*,global_limit_mib=163840,free_reserve_mib=5120,max_quota_mib=512,max_projects=5):
  self.base=pathlib.Path(base)
  if not self.base.is_absolute() or self.base.resolve()!=self.base:raise ValueError('Canonical storage root required')
  if not all(type(v) is int for v in (global_limit_mib,free_reserve_mib,max_quota_mib,max_projects)) or not 64<=max_quota_mib<=122880 or not 1<=max_projects<=100 or global_limit_mib<max_quota_mib or free_reserve_mib<1:raise ValueError('Invalid shared pool policy')
  self.limit=global_limit_mib*MIB;self.reserve=free_reserve_mib*MIB;self.max_quota=max_quota_mib;self.max_projects=max_projects
 @contextlib.contextmanager
 def locked(self):
  if os.geteuid()!=0:raise PermissionError('Root storage assembly required')
  directory(self.base)
  for name in ('account-images','account-meta','accounts','projects','account-archives'):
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
 def read(self,owner,*,allow_incomplete=False):
  path=self.metadata_path(owner)
  fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
  try:
   info=os.fstat(fd)
   if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_nlink!=1 or info.st_mode&0o777!=0o600 or info.st_size>65536:raise PoolRecoveryRequired('Invalid pool metadata')
   with os.fdopen(fd,'rb',closefd=False) as source:data=json.load(source)
  finally:os.close(fd)
  if set(data)!={'owner','generation','quota_mib','state','projects'} or data['owner']!=identity(owner) or identity(data['generation'])!=data['generation'] or data['state'] not in ('ready','pending','retiring') or type(data['quota_mib']) is not int or not 64<=data['quota_mib']<=122880 or not isinstance(data['projects'],dict) or len(data['projects'])>100:raise PoolRecoveryRequired('Pool reconciliation required')
  for project,value in data['projects'].items():
   identity(project)
   if not isinstance(value,dict) or set(value)!={'uid','state'} or value['state'] not in ('pending','ready','deleting') or type(value['uid']) is not int or not (value['uid']==1000 or 20000<=value['uid']<=89999):raise PoolRecoveryRequired('Project binding reconciliation required')
  if not allow_incomplete and (data['state']!='ready' or any(v['state']!='ready' for v in data['projects'].values())):raise PoolRecoveryRequired('Pool reconciliation required')
  if data['state'] in ('pending','retiring') and data['projects']:raise PoolRecoveryRequired('Invalid pending account')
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
  if len(result)!=3 or not re.fullmatch(r'/dev/loop[0-9]+',result[0]) or result[1]!='ext4' or not {'rw','nodev','nosuid','noexec','noatime'}.issubset(set(result[2].split(','))):raise PoolRecoveryRequired('Pool filesystem identity mismatch')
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
   pool.mkdir(mode=0o700);sync_directory(pool.parent);mount_image(image,pool,noatime=True);os.chmod(pool,0o700);sync_directory(pool)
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
   subprocess.run(['mount','-o','remount,bind,nodev,nosuid,noexec,noatime',str(target)],check=True,timeout=10)
   self.verify_binding(source,target,uid)
   data['projects'][project]['state']='ready';self.save(data)
 def verify_binding(self,source,target,uid):
  a=source.lstat();b=target.lstat()
  if not stat.S_ISDIR(a.st_mode) or not stat.S_ISDIR(b.st_mode) or a.st_uid!=uid or (a.st_dev,a.st_ino)!=(b.st_dev,b.st_ino) or not os.path.ismount(target):raise PoolRecoveryRequired('Project bind identity mismatch')
  flags=subprocess.run(['findmnt','-nro','FSTYPE,OPTIONS','--mountpoint',str(target)],check=True,capture_output=True,text=True,timeout=10).stdout.split()
  if len(flags)!=2 or flags[0]!='ext4' or not {'rw','nodev','nosuid','noexec','noatime'}.issubset(set(flags[1].split(','))):raise PoolRecoveryRequired('Project mount policy drift')
 def usage(self,owner):
  with self.locked():
   data=self.read(owner,allow_incomplete=True)
   if data['state']!='ready':raise PoolRecoveryRequired('Account pool not ready')
   pool=self.verify_pool(data);v=os.statvfs(pool)
   return {'quota_bytes':data['quota_mib']*MIB,'filesystem_bytes':v.f_blocks*v.f_frsize,'used_bytes':(v.f_blocks-v.f_bfree)*v.f_frsize,'available_bytes':v.f_bavail*v.f_frsize,'files_available':v.f_favail,'projects':len(data['projects'])}
 def _boot_inventory(self):
  """Validate the entire inventory under the writer lock before any mounts."""
  if os.path.lexists(self.base/'.account-migration.pending'):
   raise PoolRecoveryRequired('Storage migration requires recovery before startup')
  manifests=list((self.base/'account-meta').glob('*.json'))
  if len(manifests)>10000:raise PoolRecoveryRequired('Account inventory limit exceeded')
  images={p.name for p in (self.base/'account-images').iterdir()}
  ready=[];bindings={};seen=set()
  for manifest in sorted(manifests):
   owner=identity(manifest.stem);data=self.read(owner,allow_incomplete=True)
   image=self.image(owner)
   images.discard(image.name)
   if data['state']!='ready':continue
   if regular(image).st_size!=data['quota_mib']*MIB:raise PoolRecoveryRequired('Pool capacity drift')
   for project,binding in data['projects'].items():
    if project in seen:raise PoolRecoveryRequired('Duplicate project owner')
    seen.add(project)
    if binding['state']=='ready':bindings[project]=owner
   ready.append(data)
  if images:raise PoolRecoveryRequired('Unclaimed account image or unfinished quota operation')
  return ready,bindings

 def restore_accounts(self,*,progress=None):
  """Return ready bindings only after every required mount has been verified."""
  with self.locked():
   ready,bindings=self._boot_inventory()
   for completed,data in enumerate(ready,1):
    owner=data['owner'];image=self.image(owner);pool=self.pool(owner)
    if not pool.exists():pool.mkdir(mode=0o700);sync_directory(pool.parent)
    directory(pool);mount_image(image,pool,noatime=True);self.verify_pool(data);self.recover_thaw(data)
    for project,value in data['projects'].items():
     if value['state']!='ready':continue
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
     subprocess.run(['mount','-o','remount,bind,nodev,nosuid,noexec,noatime',str(target)],check=True,timeout=10)
     self.verify_binding(source,target,uid)
    if progress is not None:progress(completed,len(ready))
   return bindings

 def resolve_project(self,owner,project):
  """Resolve a restored ready binding; no mount/fsync on ordinary file reads.

  Caller owns broker admission/serialization. An open descriptor protects an
  active reader against a non-lazy umount during explicit project removal.
  """
  identity(owner);identity(project)
  data=self.read(owner,allow_incomplete=True);binding=data['projects'].get(project)
  if data['state']!='ready' or not binding or binding['state']!='ready':raise PoolRecoveryRequired('Project storage not ready')
  source=self.pool(owner)/project;target=self.base/'projects'/project
  a=source.lstat();b=target.lstat();pool=self.pool(owner).lstat()
  if not stat.S_ISDIR(a.st_mode) or not stat.S_ISDIR(b.st_mode) or a.st_uid!=binding['uid'] or (a.st_dev,a.st_ino)!=(b.st_dev,b.st_ino) or a.st_dev!=pool.st_dev or not os.path.ismount(target):raise PoolRecoveryRequired('Project binding changed')
  return target,binding['uid']
 def ready_account_ids(self):
  owners=[]
  for path in sorted((self.base/'account-meta').glob('*.json')):
   data=self.read(path.stem,allow_incomplete=True)
   if data['state']=='ready':
    if regular(self.image(data['owner'])).st_size!=data['quota_mib']*MIB:raise PoolRecoveryRequired('Pool capacity drift')
    owners.append(data['owner'])
   if len(owners)>10000:raise PoolRecoveryRequired('Account inventory limit exceeded')
  return owners
 def ready_bindings(self):
  result={}
  for path in (self.base/'account-meta').glob('*.json'):
   data=self.read(identity(path.stem),allow_incomplete=True)
   if data['state']!='ready':continue
   for project,binding in data['projects'].items():
    if binding['state']!='ready':continue
    if project in result:raise PoolRecoveryRequired('Duplicate project owner')
    result[project]=data['owner']
  return result

 def remove_project(self,owner,project,*,archive=True):
  """Trusted caller must first confirm all project runtime writers have ended.

  A shared-account snapshot stays private, in a distinct archive directory. It
  must never be mounted as a single-project image by a legacy restore tool.
  """
  identity(owner);identity(project)
  with self.locked():
   data=self.read(owner,allow_incomplete=True)
   if data['state']!='ready':raise PoolRecoveryRequired('Account not ready')
   source=self.pool(owner)/project;target=self.base/'projects'/project
   dest=self.base/'account-archives'/(project+'.img');marker=dest.with_suffix('.retired')
   binding=data['projects'].get(project)
   if not binding:
    if source.exists() or source.is_symlink() or target.exists() or target.is_symlink():raise PoolRecoveryRequired('Unclaimed project remains')
    if archive:
     regular(marker);record=json.loads(marker.read_text())
     if record.get('project')!=project or record.get('format')!='shared-account-snapshot-v1' or record.get('owner')!=owner or record.get('account_generation')!=data['generation']:raise PoolRecoveryRequired('Archive identity mismatch')
     if image_sha(dest)!=record.get('sha256'):raise PoolRecoveryRequired('Archive integrity mismatch')
    return
   if binding['state'] not in ('ready','pending','deleting'):raise PoolRecoveryRequired('Project state uncertain')
   pool=self.verify_pool(data)
   if source.is_symlink() or target.is_symlink():raise PoolRecoveryRequired('Project path replaced')
   if source.exists() and (not source.is_dir() or source.stat().st_uid!=binding['uid']):raise PoolRecoveryRequired('Project source replaced')
   if target.exists() and os.path.ismount(target):self.verify_binding(source,target,binding['uid'])
   binding['state']='deleting';self.save(data)
   if archive and source.exists():
    tree=tree_sha(source)
    if dest.exists() or marker.exists():
     regular(marker);record=json.loads(marker.read_text())
     if record.get('project')!=project or record.get('format')!='shared-account-snapshot-v1' or record.get('owner')!=owner or record.get('account_generation')!=data['generation'] or record.get('project_tree_sha256')!=tree or record.get('sha256')!=image_sha(dest):raise PoolRecoveryRequired('Existing archive requires recovery')
    else:
     from storage import reserve_owner_archive
     required=self.image(owner).stat().st_size
     if shutil.disk_usage(self.base).free<required+self.reserve:raise OSError('Archive disk reserve reached')
     reserve_owner_archive(dest.parent,owner,required,data['quota_mib']*MIB)
     fd,temp=tempfile.mkstemp(prefix='.snapshot-',dir=dest.parent);os.close(fd);temp=pathlib.Path(temp)
     frozen=False;snapshot_complete=False
     try:
      # Freezing pauses writes in siblings but never kills their processes.
      # No-atime mounts keep ordinary public reads free of atime writes.
      self.mark_freeze(data);frozen=True
      subprocess.run(['fsfreeze','--freeze',str(pool)],check=True,timeout=15,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
      subprocess.run(['cp','--sparse=always','--',str(self.image(owner)),str(temp)],check=True,timeout=60,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
      copied=image_sha(temp)
      if copied!=image_sha(self.image(owner)):raise PoolRecoveryRequired('Account snapshot mismatch')
      fd=os.open(temp,os.O_RDONLY|os.O_NOFOLLOW)
      try:os.fsync(fd)
      finally:os.close(fd)
      snapshot_complete=True
     finally:
      if frozen:self.recover_thaw(data)
      if not snapshot_complete:temp.unlink(missing_ok=True)
     try:
      os.link(temp,dest);sync_directory(dest.parent)
      record={'format':'shared-account-snapshot-v1','project':project,'project_uid':binding['uid'],'owner':owner,'account_generation':data['generation'],'bytes':required,'sha256':copied,'project_tree_sha256':tree}
      fd=os.open(marker,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
      with os.fdopen(fd,'w') as out:json.dump(record,out);out.flush();os.fsync(out.fileno())
      sync_directory(dest.parent)
     finally:temp.unlink(missing_ok=True)
   # Non-lazy unmount fails rather than invalidating an open HTTP/file reader.
   if target.exists() and os.path.ismount(target):subprocess.run(['umount',str(target)],check=True,timeout=15)
   if target.exists():directory(target);target.rmdir();sync_directory(target.parent)
   if source.exists():
    if not shutil.rmtree.avoids_symlink_attacks:raise PoolRecoveryRequired('Safe tree removal unavailable')
    shutil.rmtree(source);sync_directory(pool)
   del data['projects'][project];self.save(data)

 def release_account(self,owner):
  """Explicit authenticated account deletion only; never automatic expiry."""
  identity(owner)
  with self.locked():
   path=self.metadata_path(owner);image=self.image(owner);pool=self.pool(owner)
   if not path.exists():
    if image.exists() or image.is_symlink() or pool.exists() or pool.is_symlink():raise PoolRecoveryRequired('Unclaimed account remains')
    return
   data=self.read(owner,allow_incomplete=True)
   if data['projects'] or data['state'] not in ('ready','retiring'):raise PoolRecoveryRequired('Account still contains project bindings')
   if data['state']=='ready':
    self.verify_pool(data)
    for child in pool.iterdir():
     if child.name!='lost+found' or child.is_symlink() or not child.is_dir() or any(child.iterdir()):raise PoolRecoveryRequired('Account has unclaimed files')
    data['state']='retiring';self.save(data)
   if os.path.ismount(pool):
    self.verify_pool(data)
    subprocess.run(['umount',str(pool)],check=True,timeout=15)
   if pool.exists():directory(pool);pool.rmdir();sync_directory(pool.parent)
   if image.exists() or image.is_symlink():
    regular(image)
    attached=subprocess.run(['losetup','-j',str(image)],check=True,capture_output=True,timeout=10).stdout
    if attached.strip():raise PoolRecoveryRequired('Account image still attached')
    image.unlink();sync_directory(image.parent)
   path.unlink();sync_directory(path.parent)

 def mark_freeze(self,data):
  path=self.base/'account-meta'/('.freeze-'+data['owner'])
  fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  with os.fdopen(fd,'w') as out:out.write(data['generation']+'\n');out.flush();os.fsync(out.fileno())
  sync_directory(path.parent)
 def recover_thaw(self,data):
  path=self.base/'account-meta'/('.freeze-'+data['owner'])
  if not path.exists() and not path.is_symlink():return
  info=regular(path)
  if info.st_size!=37 or path.read_text()!=data['generation']+'\n':raise PoolRecoveryRequired('Freeze journal identity mismatch')
  pool=self.verify_pool(data)
  fd=os.open(pool,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
  try:
   # Linux UAPI fs.h FITHAW = _IOWR('X',120,int), on supported Linux targets.
   try:fcntl.ioctl(fd,0xC0045878,0)
   except OSError as error:
    if error.errno!=errno.EINVAL:raise
  finally:os.close(fd)
  path.unlink();sync_directory(path.parent)

def image_sha(path):
 regular(path);h=hashlib.sha256()
 with path.open('rb') as source:
  for chunk in iter(lambda:source.read(MIB),b''):h.update(chunk)
 return h.hexdigest()

def tree_sha(root):
 """Quiesced project fingerprint, never follows links or opens special files."""
 h=hashlib.sha256();seen={};count=0
 info=root.lstat();h.update(json.dumps([info.st_mode,info.st_uid,info.st_gid,info.st_mtime_ns]).encode())
 for parent,dirs,files in os.walk(root,followlinks=False):
  dirs.sort()
  for name in sorted(dirs+files):
   count+=1
   if count>100000:raise PoolRecoveryRequired('Project inventory bound exceeded')
   path=pathlib.Path(parent)/name;info=path.lstat()
   fields=[os.fsencode(str(path.relative_to(root))).hex(),info.st_mode,info.st_uid,info.st_gid,info.st_mtime_ns]
   if stat.S_ISREG(info.st_mode):
    key=(info.st_dev,info.st_ino)
    if key not in seen:
     f=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
     try:
      current=os.fstat(f)
      if (current.st_dev,current.st_ino,current.st_mode,current.st_size)!=(info.st_dev,info.st_ino,info.st_mode,info.st_size):raise PoolRecoveryRequired('Project changed during archive')
      digest=hashlib.sha256()
      with os.fdopen(f,'rb',closefd=False) as source:
       for chunk in iter(lambda:source.read(MIB),b''):digest.update(chunk)
      seen[key]=digest.hexdigest()
     finally:os.close(f)
    fields.extend([info.st_size,seen[key]])
   elif stat.S_ISLNK(info.st_mode):fields.append(os.fsencode(os.readlink(path)).hex())
   h.update(json.dumps(fields,separators=(',',':')).encode());h.update(b'\n')
 return h.hexdigest()
