#!/usr/bin/env python3
"""Narrow root-owned UNIX service: bounded filesystems; fd-relative file operations."""
import fcntl
import os, pathlib, json, uuid, stat, base64, subprocess, socketserver, socket, http.server, sys, shutil, zipfile, urllib.parse, tempfile, time, errno, threading, contextlib
BASE=pathlib.Path('/opt/zawertun-host/data')
MAX=20*1024*1024
EDITOR_MAX=2*1024*1024
MIB=1024**2
PROJECT_MAX_MB=4096
from storage_policy import disk_policy
DISK_POLICY=disk_policy(os.environ)
ACTIVE_LIMIT=DISK_POLICY['PLATFORM_STORAGE_MB']*MIB
FREE_RESERVE=DISK_POLICY['HOST_DISK_RESERVE_MB']*MIB
ARCHIVE_RETENTION_DAYS=30
REQUEST_TIMEOUT=15
MAX_WORKERS=4
LIFECYCLE_LOCK=threading.RLock()
SHARED_ENGINE=None
SHARED_BINDINGS={}

def migration_pending():
 path=BASE/'.account-migration.pending'
 return path.exists() or path.is_symlink()

def acquire_service_lock():
 # The offline migrator takes the same lock before unmounting any project.
 path=BASE/'.storage-service.lock'
 fd=os.open(path,os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
 try:
  info=os.fstat(fd)
  if not stat.S_ISREG(info.st_mode) or info.st_uid!=0 or info.st_nlink!=1 or stat.S_IMODE(info.st_mode)!=0o600:raise RuntimeError('Unsafe storage service lock')
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
 except BaseException:os.close(fd);raise
 return fd

def storage_mode():
 mode=os.environ.get('STORAGE_MODE','project')
 if mode not in ('project','account'):raise ValueError('Invalid storage mode')
 return mode

def account_engine():
 global SHARED_ENGINE
 if SHARED_ENGINE is None or SHARED_ENGINE.base!=BASE:
  # Reuse this module when running as a script; do not instantiate a second
  # service/module copy through the shared filesystem helper import.
  if __name__=='__main__':sys.modules.setdefault('storage',sys.modules[__name__])
  from shared_account_storage import SharedAccountStorage
  SHARED_ENGINE=SharedAccountStorage(BASE,global_limit_mib=ACTIVE_LIMIT//MIB,free_reserve_mib=FREE_RESERVE//MIB,max_quota_mib=int(os.environ.get('USER_STORAGE_MB','512')),max_projects=int(os.environ.get('MAX_PROJECTS','5')))
 return SHARED_ENGINE

def refresh_account_bindings():
 global SHARED_BINDINGS
 SHARED_BINDINGS=account_engine().ready_bindings()

def account_usage(owner):
 from shared_account_storage import identity
 identity(owner);engine=account_engine()
 if not engine.metadata_path(owner).exists():
  if engine.image(owner).exists() or engine.pool(owner).exists():raise ValueError('Unclaimed account storage requires recovery')
  return {'scope':'account','account_id':owner,'allocated':False,'used':0,'total':engine.max_quota*MIB,'available':engine.max_quota*MIB,'files_available':None}
 usage=engine.usage(owner)
 return {'scope':'account','account_id':owner,'allocated':True,'used':usage['used_bytes'],'total':usage['quota_bytes'],'available':usage['available_bytes'],'files_available':usage['files_available']}

def dispatch_account(b):
 engine=account_engine();op=b.get('op')
 if op=='account-usage':return account_usage(b['account'])
 if op=='account-release':
  try:engine.release_account(b['account'])
  finally:refresh_account_bindings()
  return {'ok':True}
 ident=b['id'];location(ident) # canonical UUID before any action
 account=b.get('account')
 from shared_account_storage import identity
 identity(account)
 if op=='account-allocate':
  if b.get('account_quota_mb')!=engine.max_quota:raise ValueError('Account quota policy mismatch')
  generation=engine.allocate_account(account,engine.max_quota)
  usage=engine.usage(account)
  if usage['available_bytes']<65536 or usage['files_available']<2:raise ValueError('Account disk quota reached')
  try:engine.attach_project(account,ident,1000,generation=generation)
  finally:refresh_account_bindings()
  return {'ok':True,'scope':'account'}
 if op in ('account-archive','account-discard'):
  if op=='account-archive' and b.get('archive_owner')!=account:raise ValueError('Archive owner mismatch')
  try:engine.remove_project(account,ident,archive=op=='account-archive')
  finally:refresh_account_bindings()
  return {'ok':True}
 if op=='account-project-usage':
  engine.resolve_project(account,ident)
  return account_usage(account)
 if op not in ('read','list','write','mkdir','rename','delete','extract'):raise ValueError('Shared storage protocol required')
 # The shared lock also coordinates accepted file writes with backup/drain.
 with engine.locked():
  root,owner=engine.resolve_project(account,ident)
  return fileop(root,b,owner)

STATIC_MIME={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript; charset=utf-8','.mjs':'application/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.txt':'text/plain; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.ico':'image/vnd.microsoft.icon','.woff':'font/woff','.woff2':'font/woff2'}

def parts(s):
 if not isinstance(s,str) or len(s)>1024 or s.startswith('/') or '\\' in s or '\0' in s or any(x in ('.','..') for x in s.split('/')): raise ValueError('Invalid path')
 return [x for x in s.split('/') if x]

def single_regular_file(info):
 return stat.S_ISREG(info.st_mode) and info.st_nlink==1

def open_static_file(root,request_path):
 decoded=urllib.parse.unquote(request_path,errors='strict')
 trailing=decoded.endswith('/')
 names=parts(decoded.rstrip('/')) if decoded else []
 if any(name.startswith('.') for name in names):
  raise ValueError('Hidden paths are not public')
 current=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  served_name='index.html'
  if not names:
   name=served_name
   result=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=current)
  else:
   result=None
   for index,name in enumerate(names):
    last=index==len(names)-1
    flags=os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK
    if not last or trailing: flags|=os.O_DIRECTORY
    child=os.open(name,flags,dir_fd=current)
    try:
     info=os.fstat(child)
     if stat.S_ISDIR(info.st_mode):
      os.close(current);current=child;child=-1
      if last:
       result=os.open('index.html',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=current)
     elif last and stat.S_ISREG(info.st_mode):
      served_name=name;result=child;child=-1
     else: raise ValueError('Static path is not a regular file')
    finally:
     if child>=0: os.close(child)
   if result is None: raise ValueError('Static file not found')
  info=os.fstat(result)
  if not single_regular_file(info) or info.st_size>MAX:
   os.close(result);raise ValueError('Static file is not a bounded regular file')
  suffix=pathlib.PurePosixPath(served_name).suffix.lower()
  return result,STATIC_MIME.get(suffix,'application/octet-stream'),info.st_size
 finally: os.close(current)

def parent(root,p):
 xs=parts(p)
 if not xs: raise ValueError('Root operation forbidden')
 fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
 try:
  for x in xs[:-1]:
   nxt=os.open(x,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd);os.close(fd);fd=nxt
  return fd,xs[-1]
 except: os.close(fd); raise

def child_dir(fd,name,owner=1000):
 mode=0o700 if owner!=1000 else 0o755
 try: os.mkdir(name,mode,dir_fd=fd)
 except FileExistsError: pass
 nxt=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
 if os.geteuid()==0:
  os.fchown(nxt,owner,owner);os.fchmod(nxt,mode)
 return nxt

def clean_entry(fd,name):
 try: info=os.stat(name,dir_fd=fd,follow_symlinks=False)
 except FileNotFoundError: return
 if stat.S_ISDIR(info.st_mode):
  child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
  try:
   for item in os.listdir(child): clean_entry(child,item)
  finally: os.close(child)
  os.rmdir(name,dir_fd=fd)
 else: os.unlink(name,dir_fd=fd)

def extract_zip(root,p,owner=1000):
 fd,name=parent(root,p);tmp='.extract-'+uuid.uuid4().hex
 try:
  archive_fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
  with os.fdopen(archive_fd,'rb') as source:
   if not single_regular_file(os.fstat(source.fileno())): raise ValueError('Archive must be a regular file')
   stem=name[:-4] if name.lower().endswith('.zip') else ''
   if not stem or stem in ('.','..') or ':' in stem: raise ValueError('Expected a .zip file')
   try: os.stat(stem,dir_fd=fd,follow_symlinks=False)
   except FileNotFoundError: pass
   else: raise ValueError('Extraction folder already exists: '+stem)
   os.mkdir(tmp,0o700,dir_fd=fd)
   tmp_stat=os.stat(tmp,dir_fd=fd,follow_symlinks=False)
   tmp_fd=os.open(tmp,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
   try:
    seen=set();total=0;count=0
    with zipfile.ZipFile(source) as archive:
     infos=archive.infolist()
     if len(infos)>1000: raise ValueError('Archive contains too many entries')
     for info in infos:
      raw=info.filename[:-1] if info.is_dir() and info.filename.endswith('/') else info.filename
      names=parts(raw)
      if not names or ':' in names[0]: raise ValueError('Invalid archive path')
      path='/'.join(names)
      if path in seen: raise ValueError('Duplicate archive path')
      seen.add(path);count+=1
      if count>1000: raise ValueError('Archive contains too many entries')
      mode=(info.external_attr>>16)&0xffff;kind=stat.S_IFMT(mode)
      if kind not in (0,stat.S_IFREG,stat.S_IFDIR): raise ValueError('Archive contains a special file')
      if info.flag_bits&1: raise ValueError('Encrypted archives are not supported')
      if info.is_dir():
       if kind not in (0,stat.S_IFDIR): raise ValueError('Invalid archive directory')
       out=tmp_fd
       for part in names:
        nxt=child_dir(out,part,owner)
        if out!=tmp_fd: os.close(out)
        out=nxt
       if out!=tmp_fd: os.close(out)
       continue
      if kind==stat.S_IFDIR: raise ValueError('Invalid archive file')
      if info.file_size>MAX: raise ValueError('Archive file exceeds 20 MiB')
      total+=info.file_size
      if total>100*1024*1024: raise ValueError('Expanded archive exceeds 100 MiB')
      out=tmp_fd
      for part in names[:-1]:
       nxt=child_dir(out,part,owner)
       if out!=tmp_fd: os.close(out)
       out=nxt
      file_fd=os.open(names[-1],os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=out)
      try:
       written=0
       with archive.open(info,'r') as item:
        while True:
         chunk=item.read(64*1024)
         if not chunk: break
         written+=len(chunk)
         if written>MAX or written>info.file_size or total-info.file_size+written>100*1024*1024: raise ValueError('Expanded archive exceeds its size limit')
         view=memoryview(chunk)
         while view:
          n=os.write(file_fd,view);view=view[n:]
       if written!=info.file_size: raise ValueError('Archive entry size mismatch')
       if os.geteuid()==0: os.fchown(file_fd,owner,owner)
       os.fchmod(file_fd,0o600 if owner!=1000 else 0o644);os.fsync(file_fd)
      finally: os.close(file_fd)
      if out!=tmp_fd: os.close(out)
    current=os.stat(tmp,dir_fd=fd,follow_symlinks=False)
    if (current.st_dev,current.st_ino)!=(tmp_stat.st_dev,tmp_stat.st_ino) or not stat.S_ISDIR(current.st_mode): raise ValueError('Temporary extraction path changed')
    os.rename(tmp,stem,src_dir_fd=fd,dst_dir_fd=fd)
    if os.geteuid()==0: os.fchown(tmp_fd,owner,owner)
    os.fchmod(tmp_fd,0o700 if owner!=1000 else 0o755)
    return {'ok':True,'directory':stem,'files':count,'expanded_bytes':total}
   finally: os.close(tmp_fd)
 except:
  clean_entry(fd,tmp)
  raise
 finally: os.close(fd)

def fileop(root,b,owner=1000):
 op=b['op']; p=b.get('path',''); parts(p)
 if op=='extract': return extract_zip(root,p,owner)
 if op=='list':
  fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
  try:
   for x in parts(p):
    nxt=os.open(x,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd);os.close(fd);fd=nxt
   result=[]
   for name in sorted(os.listdir(fd))[:2000]:
    try: s=os.stat(name,dir_fd=fd,follow_symlinks=False)
    except FileNotFoundError: continue
    result.append(dict(name=name,size=s.st_size,modified=s.st_mtime*1000,directory=stat.S_ISDIR(s.st_mode),symlink=stat.S_ISLNK(s.st_mode)))
   return {'files':result}
  finally: os.close(fd)
 fd,name=parent(root,p)
 try:
  if op=='read':
   format=b.get('format','utf8')
   if format not in ('utf8','base64'): raise ValueError('Invalid file format')
   f=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
   with os.fdopen(f,'rb') as h:
    s=os.fstat(h.fileno())
    if not single_regular_file(s) or s.st_size>MAX: raise ValueError('Not a regular file or too large')
    if format=='utf8' and s.st_size>EDITOR_MAX: raise ValueError('Editor file limit is 2 MiB')
    data=h.read(MAX+1)
    if len(data)>MAX: raise ValueError('Too large')
   if format=='base64': return {'base64':base64.b64encode(data).decode('ascii')}
   try: return {'content':data.decode('utf8')}
   except UnicodeDecodeError: raise ValueError('File is not UTF-8 text')
  if op=='write':
   data=base64.b64decode(b['base64'],validate=True) if 'base64' in b else b.get('content','').encode()
   if len(data)>MAX: raise ValueError('Upload exceeds 20 MiB')
   temp='.upload-'+uuid.uuid4().hex
   try:
    f=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600 if owner!=1000 else 0o644,dir_fd=fd)
    with os.fdopen(f,'wb') as h:
     h.write(data);h.flush();os.fsync(h.fileno())
     if os.geteuid()==0: os.fchown(h.fileno(),owner,owner)
    os.rename(temp,name,src_dir_fd=fd,dst_dir_fd=fd)
   finally:
    try: os.unlink(temp,dir_fd=fd)
    except FileNotFoundError: pass
  elif op=='mkdir':
   os.mkdir(name,0o700 if owner!=1000 else 0o755,dir_fd=fd)
   child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
   try:
    if os.geteuid()==0: os.fchown(child,owner,owner)
   finally: os.close(child)
  elif op=='delete':
   s=os.stat(name,dir_fd=fd,follow_symlinks=False)
   if stat.S_ISDIR(s.st_mode): os.rmdir(name,dir_fd=fd) # only empty directories, intentionally
   else: os.unlink(name,dir_fd=fd)
  elif op=='rename':
   other,new=parent(root,b['to'])
   try: os.rename(name,new,src_dir_fd=fd,dst_dir_fd=other)
   finally: os.close(other)
  else: raise ValueError('Unknown operation')
  return {'ok':True}
 finally: os.close(fd)

def location(ident):
 if str(uuid.UUID(ident))!=ident: raise ValueError('Invalid project ID')
 return BASE/'projects'/ident, BASE/'images'/(ident+'.img')

def mount_image(image, root, *, noatime=False):
 enforcing = os.environ.get('ZAWERTUN_STORAGE_SELINUX') == '1'
 context = 'system_u:object_r:container_file_t:s0'
 if not os.path.ismount(root):
  options = 'loop,nodev,nosuid,noexec'+(',noatime' if noatime else '')
  if enforcing:
   options += ',context=' + context
  subprocess.run(['mount','-o',options,str(image),str(root)],
                 check=True,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
 if enforcing:
  mounted_context = os.getxattr(root,'security.selinux').rstrip(b'\0').decode()
  if mounted_context != context:
   raise RuntimeError(f'Unexpected SELinux context for {root}: {mounted_context}')

def mount(ident):
 root,img=location(ident)
 mount_image(img,root)

def _notify_systemd(payload):
 address=os.environ.get('NOTIFY_SOCKET')
 if address:
  if address.startswith('@'): address='\0'+address[1:]
  with socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM) as signal:
   signal.sendto(payload,address)

def notify_ready():
 _notify_systemd(b'READY=1\nSTATUS=Mounted project filesystems and listening')

def restore_notifier(started):
 # Match TimeoutStartSec=180. Never extend on a timer or on an unverified
 # mount. Even steady progress may only extend startup to 15 minutes.
 if not os.environ.get('NOTIFY_SOCKET'):return None
 last_sent=started
 deadline=started+900
 def progress(completed,total):
  nonlocal last_sent
  now=time.monotonic()
  remaining_us=int((deadline-now)*1_000_000)
  if remaining_us<=0:raise TimeoutError('Storage restore exceeded startup budget')
  if now-last_sent<30:return
  window_us=min(180_000_000,remaining_us)
  _notify_systemd(f'EXTEND_TIMEOUT_USEC={window_us}\nSTATUS=Verified {completed}/{total} account pools'.encode('ascii'))
  last_sent=now
 return progress

def image_bytes(folder):
 return sum(path.stat().st_size for path in folder.glob('*.img'))

def create_image(image,size):
 # Publish only a fully formatted image. Keep the reservation after mkfs,
 # which would otherwise discard the preallocated blocks.
 fd,temporary=tempfile.mkstemp(prefix='.'+image.name+'-',dir=image.parent)
 try:
  with os.fdopen(fd,'wb') as handle:
   os.posix_fallocate(handle.fileno(),0,size)
  subprocess.run(['mkfs.ext4','-q','-m','0','-E','nodiscard',temporary],
                 check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  # Link fails if another allocator already published this image.
  os.link(temporary,image)
 finally:
  os.unlink(temporary)

def expire_archives(now=None,directory=None):
 cutoff=(time.time() if now is None else now)-ARCHIVE_RETENTION_DAYS*86400
 directory=directory if directory is not None else BASE/'archived'
 count=0
 for marker in directory.glob('*.retired'):
  ident=marker.stem
  try: location(ident)
  except ValueError: continue
  if marker.stat().st_mtime>cutoff: continue
  (directory/(ident+'.img')).unlink(missing_ok=True)
  marker.unlink()
  count+=1
 return count

def archive_metadata(marker):
 try:
  value=json.loads(marker.read_text())
  owner=str(uuid.UUID(value['owner']))
  size=int(value['bytes'])
  if size<0: raise ValueError()
  return owner,size
 except (OSError,KeyError,TypeError,ValueError,json.JSONDecodeError):
  # Empty legacy markers deliberately remain outside automatic per-owner cleanup.
  return None

def reserve_owner_archive(directory,owner,required,limit):
 entries=[];used=0
 for marker in directory.glob('*.retired'):
  metadata=archive_metadata(marker)
  if not metadata or metadata[0]!=owner: continue
  image=directory/(marker.stem+'.img')
  size=image.stat().st_size if image.exists() else metadata[1]
  used+=size;entries.append((marker.stat().st_mtime,marker,image,size))
 for _,marker,image,size in sorted(entries):
  if used+required<=limit: break
  image.unlink(missing_ok=True);marker.unlink(missing_ok=True);used-=size
 if used+required>limit: raise ValueError('Account archive storage budget reached')

def dispatch(b):
 if b.get('op')=='health': return {'ok':not migration_pending(),**({'maintenance':True} if migration_pending() else {}),**({'storage_mode':'account','account_quota_mb':account_engine().max_quota} if storage_mode()=='account' else {})}
 with LIFECYCLE_LOCK:
  return dispatch_locked(b)

def routing_digest(bindings):
 import hashlib
 return hashlib.sha256(json.dumps(bindings,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def dispatch_locked(b):
 if migration_pending():raise RuntimeError('Storage migration requires recovery')
 op=b.get('op')
 if op=='health': return dispatch({'op':'health'})
 if op=='expire-archives': return {'removed':expire_archives()+expire_archives(directory=BASE/'account-archives')}
 if op=='quota-status' and storage_mode()=='account':
  engine=account_engine()
  usage=dispatch_locked({'op':'host-usage'})
  return {**usage,**dispatch({'op':'health'}),'max_projects':engine.max_projects,
          'routing_sha256':routing_digest(SHARED_BINDINGS)}
 if op=='host-usage':
  d=shutil.disk_usage(BASE);m={}
  for line in pathlib.Path('/proc/meminfo').read_text().splitlines():
   k,v=line.split(':',1);m[k]=int(v.strip().split()[0])*1024
  return {'disk_used':d.used,'disk_total':d.total,'disk_free':d.free,
          'active_storage_reserved':image_bytes(BASE/'images')+image_bytes(BASE/'account-images'),'active_storage_limit':ACTIVE_LIMIT,
          'account_pool_ids':sorted(account_engine().ready_account_ids()) if storage_mode()=='account' else [],
          'archive_storage_reserved':image_bytes(BASE/'archived')+image_bytes(BASE/'account-archives'),'disk_free_reserve':FREE_RESERVE,
          'memory_used':m['MemTotal']-m['MemAvailable'],'memory_total':m['MemTotal'],'load':os.getloadavg()[0]}
 if storage_mode()=='account':return dispatch_account(b)
 ident=b['id']
 root,img=location(ident)
 owner=int(b.get('uid',1000))
 if owner!=1000 and not 20000<=owner<=89999: raise ValueError('Invalid project UID')
 if op=='allocate':
  size=int(b.get('size',500))
  if not 64<=size<=PROJECT_MAX_MB: raise ValueError('Invalid storage size')
  root.mkdir(parents=True,exist_ok=True)
  img.parent.mkdir(parents=True,exist_ok=True)
  if not img.exists():
   requested=size*MIB
   if image_bytes(img.parent)+requested>ACTIVE_LIMIT: raise ValueError('Active project storage budget reached')
   if shutil.disk_usage(BASE).free<requested+FREE_RESERVE: raise ValueError('Insufficient free space on the host')
   create_image(img,requested)
  mount(ident)
  os.chown(root,owner,owner); os.chmod(root,0o700 if owner!=1000 else 0o755)
  return {'ok':True}
 if op in ('archive','discard'):
  if os.path.ismount(root): subprocess.run(['umount',str(root)],check=True)
  if op=='discard':
   img.unlink(missing_ok=True)
  elif img.exists():
   dest=BASE/'archived';dest.mkdir(exist_ok=True)
   archived=dest/img.name
   if archived.exists(): raise ValueError('Project archive already exists')
   marker=dest/(ident+'.retired')
   archive_owner=b.get('archive_owner')
   archive_limit_mb=int(b.get('archive_limit_mb',0))
   if not isinstance(archive_owner,str) or str(uuid.UUID(archive_owner))!=archive_owner: raise ValueError('Invalid archive owner')
   if not 64<=archive_limit_mb<=122880: raise ValueError('Invalid archive storage budget')
   size=img.stat().st_size
   expire_archives()
   reserve_owner_archive(dest,archive_owner,size,archive_limit_mb*MIB)
   temporary=dest/('.'+ident+'.retired-'+uuid.uuid4().hex)
   temporary.write_text(json.dumps({'owner':archive_owner,'bytes':size},separators=(',',':')))
   os.chmod(temporary,0o600)
   try:
    img.rename(archived)
    temporary.rename(marker)
   except:
    if archived.exists() and not img.exists(): archived.rename(img)
    raise
   finally: temporary.unlink(missing_ok=True)
  try: root.rmdir()
  except FileNotFoundError: pass
  except OSError as error:
   if error.errno!=errno.ENOTEMPTY: raise
  return {'ok':True}
 if not os.path.ismount(root):
  if img.exists(): mount(ident)
  else: raise ValueError('Project filesystem not mounted')
 if b['op']=='usage':
  s=os.statvfs(root);return {'used':(s.f_blocks-s.f_bfree)*s.f_frsize,'total':s.f_blocks*s.f_frsize,'available':s.f_bavail*s.f_frsize,'files_available':s.f_favail}
 return fileop(root,b,owner)

class BoundedStorageServer(socketserver.ThreadingMixIn,socketserver.UnixStreamServer):
 daemon_threads=True
 request_queue_size=8
 max_workers=MAX_WORKERS

 def __init__(self,*args,**kwargs):
  self.workers=threading.BoundedSemaphore(self.max_workers)
  super().__init__(*args,**kwargs)

 def process_request(self,request,address):
  if not self.workers.acquire(blocking=False):
   try:
    request.settimeout(1)
    request.sendall(b'HTTP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
   except OSError: pass
   finally: self.shutdown_request(request)
   return
  try: super().process_request(request,address)
  except BaseException:
   self.workers.release()
   raise

 def process_request_thread(self,request,address):
  try: super().process_request_thread(request,address)
  finally: self.workers.release()

class StorageHandler(http.server.BaseHTTPRequestHandler):
 def setup(self):
  self.request.settimeout(REQUEST_TIMEOUT)
  super().setup()
  self.deadline=threading.Timer(REQUEST_TIMEOUT,self._expire_connection)
  self.deadline.daemon=True
  self.deadline.start()
 def _expire_connection(self):
  try: self.connection.shutdown(socket.SHUT_RDWR)
  except OSError: pass
 def finish(self):
  self.deadline.cancel()
  super().finish()
 def handle(self):
  try: super().handle()
  except (BrokenPipeError,ConnectionResetError): pass
 def log_message(self,*args): pass
 def _empty(self,status):
  self.send_response(status);self.send_header('Content-Length','0');self.send_header('Cache-Control','no-store');self.end_headers()
 def _static(self,send_body):
  if migration_pending():return self._empty(503)
  path=urllib.parse.urlsplit(self.path).path;pieces=path.split('/',3)
  if len(pieces)<3 or pieces[1]!='public': return self._empty(404)
  try:
   with LIFECYCLE_LOCK:
    root,_=location(pieces[2])
    if storage_mode()=='account':
     owner=SHARED_BINDINGS.get(pieces[2])
     if owner is None:return self._empty(404)
     root,_=account_engine().resolve_project(owner,pieces[2])
    elif not os.path.ismount(root):
     if not (BASE/'images'/(pieces[2]+'.img')).exists(): return self._empty(404)
     mount(pieces[2])
    fd,mime,size=open_static_file(root,pieces[3] if len(pieces)>3 else '')
  except (ValueError,OSError,UnicodeError,RuntimeError,subprocess.CalledProcessError): return self._empty(404)
  try:
   self.send_response(200);self.send_header('Content-Type',mime);self.send_header('Content-Length',str(size));self.send_header('X-Content-Type-Options','nosniff');self.send_header('Cache-Control','no-cache');self.end_headers()
   if send_body:
    remaining=size
    while remaining:
     chunk=os.read(fd,min(remaining,64*1024))
     if not chunk: break
     self.wfile.write(chunk)
     remaining-=len(chunk)
  finally: os.close(fd)
 def do_GET(self): self._static(True)
 def do_HEAD(self): self._static(False)
 def do_POST(self):
  if self.path!='/':
   self._empty(405 if self.path.startswith('/public/') else 404);return
  try:
   n=int(self.headers.get('Content-Length','0'))
   if n<1 or n>MAX*2: raise ValueError('Invalid request size')
   body=json.loads(self.rfile.read(n))
  except Exception as error:
   self._json_response(400,{'error':str(error)[:200]})
   return
  guard=contextlib.nullcontext() if isinstance(body,dict) and body.get('op')=='health' else LIFECYCLE_LOCK
  with guard:
   try: result=dispatch(body);code=200
   except Exception as error: result={'error':str(error)[:200]};code=503 if migration_pending() else (507 if isinstance(error,OSError) and error.errno in (errno.ENOSPC,errno.EDQUOT) else 400)
   self._json_response(code,result)
 def _json_response(self,code,result):
  data=json.dumps(result).encode()
  self.send_response(code)
  self.send_header('Content-Type','application/json')
  self.send_header('Content-Length',str(len(data)))
  self.end_headers()
  self.wfile.write(data)
 def do_PUT(self): self._empty(405)
 def do_DELETE(self): self._empty(405)
 def do_PATCH(self): self._empty(405)
 def do_OPTIONS(self): self._empty(405)
if __name__=='__main__':
 started=time.monotonic()
 BASE.mkdir(exist_ok=True)
 service_lock=acquire_service_lock()
 if migration_pending():raise RuntimeError('Storage migration requires recovery before startup')
 mode=storage_mode()
 if mode=='account' and any((BASE/'images').glob('*.img')):raise RuntimeError('Legacy storage migration incomplete')
 if mode=='project' and any((BASE/'account-meta').glob('*.json')):raise RuntimeError('Shared storage requires compatible broker')
 service_root=BASE/'mariadb';service_image=BASE/'mariadb.img'
 service_root.mkdir(exist_ok=True)
 if not service_image.exists():
  create_image(service_image,4096*MIB)
 mount_image(service_image,service_root)
 if mode=='account':
  progress=None if '--restore' in sys.argv else restore_notifier(started)
  SHARED_BINDINGS=account_engine().restore_accounts(progress=progress)
 else:
  for img in (BASE/'images').glob('*.img'): mount(img.stem)
 if '--restore' in sys.argv: sys.exit(0)
 run=pathlib.Path('/run/zawertun-storage');run.mkdir(exist_ok=True)
 sock=run/'storage.sock'
 if sock.exists(): sock.unlink()
 with BoundedStorageServer(str(sock),StorageHandler) as server:
  os.chmod(sock,0o660)
  if os.environ.get('ZAWERTUN_STORAGE_SELINUX')=='1':
   subprocess.run(['/usr/sbin/restorecon','-F',str(sock)],check=True)
  notify_ready()
  server.serve_forever()
