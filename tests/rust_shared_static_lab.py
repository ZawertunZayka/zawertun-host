#!/usr/bin/env python3
"""Hosted disposable CI only: actual Rust shared binds and wrong-leaf negatives.

Never opens platform paths or changes existing system services. This tests static
binding identity, not PHP/SFTP/host attestation or production compatibility.
"""
import http.client,json,os,pathlib,shutil,signal,socket,subprocess,sys,tempfile,time,uuid
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
from shared_account_pool import require_lab,command
from shared_account_storage import SharedAccountStorage

class UnixHttp(http.client.HTTPConnection):
 def __init__(self,path):super().__init__('localhost',timeout=5);self.path=path
 def connect(self):self.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);self.sock.settimeout(5);self.sock.connect(str(self.path))
def request(path,url,method='GET'):
 connection=UnixHttp(path)
 try:
  connection.request(method,url);response=connection.getresponse();body=response.read(4096)
  return response.status,body,response.getheader('content-length')
 finally:connection.close()
def unmount(target):
 deadline=time.monotonic()+5
 while True:
  result=subprocess.run(['umount','--',str(target)],env={**os.environ,'LC_ALL':'C'},capture_output=True,timeout=10)
  if result.returncode==0:return
  if b'target is busy' not in result.stderr or time.monotonic()>=deadline:
   raise RuntimeError('Lab non-lazy unmount failed')
  time.sleep(.05)

def main():
 require_lab();binary=pathlib.Path(os.environ['ZAWERTUN_RUST_STATIC_TEST_BIN']).resolve(strict=True)
 root=pathlib.Path(tempfile.mkdtemp(prefix='zh-rust-shared-static-'));os.chmod(root,0o700)
 process=None;log=None
 try:
  data=root/'data';data.mkdir(mode=0o700);(data/'images').mkdir(mode=0o700)
  engine=SharedAccountStorage(data,global_limit_mib=256,free_reserve_mib=1,max_quota_mib=64)
  owner=str(uuid.uuid4());projects=[str(uuid.uuid4()) for _ in range(4)]
  generation=engine.allocate_account(owner,64)
  for index,project in enumerate(projects[:2]):
   engine.attach_project(owner,project,1000,generation=generation)
   file=data/'projects'/project/'index.html';file.write_text('project-'+str(index));os.chown(file,1000,1000)
  other_owner,other_project=str(uuid.uuid4()),str(uuid.uuid4())
  other_generation=engine.allocate_account(other_owner,64)
  engine.attach_project(other_owner,other_project,1000,generation=other_generation)
  other_file=data/'projects'/other_project/'index.html';other_file.write_text('other-account');os.chown(other_file,1000,1000)
  socket_path=root/'static.sock';log=(root/'server.private.log').open('w')
  environment={**os.environ,'ZAWERTUN_EXPERIMENTAL_STATIC':'1','ZAWERTUN_STATIC_STORAGE_MODE':'account','ZAWERTUN_STATIC_AUTO_RELOAD':'0'}
  environment.pop('ZAWERTUN_STATIC_ALLOW_UNMOUNTED',None)
  def start():
   nonlocal process
   process=subprocess.Popen([str(binary),str(data/'projects'),str(socket_path)],env=environment,stdin=subprocess.DEVNULL,stdout=log,stderr=log)
   deadline=time.monotonic()+10
   while time.monotonic()<deadline:
    if process.poll() is not None:raise RuntimeError('Rust account reader exited during startup')
    try:
     status,body,_=request(socket_path,'/_health')
     assert status==200 and json.loads(body)=={'status':'ok','storage_mode':'account','binding_attestation':1}
     return
    except (OSError,http.client.HTTPException):time.sleep(.05)
   raise RuntimeError('Rust account reader startup timeout')
  def stop(shutdown_signal=signal.SIGINT):
   nonlocal process
   process.send_signal(shutdown_signal);process.wait(timeout=10);assert process.returncode==0;process=None
   assert not socket_path.exists()
  def check(index,status=200):
   response,body,_=request(socket_path,f'/public/{projects[index]}/');assert response==status
   if status==200:assert body==('project-'+str(index)).encode()
  def reload_until(index,notify=True):
   original_pid=process.pid
   if notify:process.send_signal(signal.SIGHUP)
   deadline=time.monotonic()+10
   while time.monotonic()<deadline:
    assert process.poll() is None and process.pid==original_pid
    status,body,_=request(socket_path,f'/public/{projects[index]}/')
    if status==200:
     assert body==('project-'+str(index)).encode();return
    assert status==404;time.sleep(.05)
   raise RuntimeError('Trusted reader reload did not adopt ready metadata')
  def bind(source,target):
   command('mount','--bind',str(source),str(target));command('mount','-o','remount,bind,nodev,nosuid,noexec,noatime',str(target))
  alternate=root/'symlink-data';alternate.symlink_to(data,target_is_directory=True)
  refused=subprocess.run([str(binary),str(alternate/'projects'),str(root/'forbidden.sock')],env=environment,stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10)
  assert refused.returncode!=0 and not (root/'forbidden.sock').exists()
  start();check(0);check(1)
  response,body,length=request(socket_path,f'/public/{projects[0]}/','HEAD');assert response==200 and not body and length=='9'
  target=data/'projects'/projects[0];source=engine.pool(owner)/projects[0]
  # The same ext4/device check would accept both incorrect targets below.
  unmount(target);bind(engine.pool(owner)/projects[1],target);check(0,404);check(1)
  unmount(target);bind(engine.pool(other_owner)/other_project,target);check(0,404)
  assert request(socket_path,f'/public/{other_project}/')[1]==b'other-account'
  unmount(target);bind(engine.pool(owner),target);check(0,404)
  unmount(target);bind(source,target);check(0)
  metadata=engine.read(owner);metadata['projects'][projects[0]]['state']='deleting';engine.save(metadata);check(0,404);check(1)
  metadata['projects'][projects[0]]['state']='ready';engine.save(metadata);check(0)
  # Correct old target must not authorize a symlink-swapped source path.
  original=engine.pool(owner)/'saved-leaf';os.rename(source,original);source.symlink_to(projects[1]);check(0,404)
  source.unlink();os.rename(original,source);check(0)
  # Fresh generation cannot reuse the startup authorization index.
  metadata['generation']=str(uuid.uuid4());engine.save(metadata);check(0,404);check(1,404)
  assert request(socket_path,f'/public/{other_project}/')[0]==200
  reload_until(0);check(1)
  engine.attach_project(owner,projects[2],1000,generation=metadata['generation'])
  file=data/'projects'/projects[2]/'index.html';file.write_text('project-2');os.chown(file,1000,1000)
  check(2,404);reload_until(2);check(0);check(1)
  (data/'.account-migration.pending').write_text('pending');check(0,404)
  (data/'.account-migration.pending').unlink()
  stop();environment['ZAWERTUN_STATIC_AUTO_RELOAD']='1';start()
  auto_pid=process.pid
  engine.attach_project(owner,projects[3],1000,generation=metadata['generation'])
  file=data/'projects'/projects[3]/'index.html';file.write_text('project-3');os.chown(file,1000,1000)
  reload_until(3,notify=False)
  metadata=engine.read(owner);metadata['projects'][projects[3]]['state']='deleting';engine.save(metadata);check(3,404)
  # The old index must remain safe while invalid metadata prevents publication.
  manifest=data/'account-meta'/(owner+'.json');valid=manifest.read_bytes();manifest.write_bytes(b'{')
  time.sleep(.15);assert process.poll() is None
  check(3,404);assert request(socket_path,f'/public/{other_project}/')[0]==200
  manifest.write_bytes(valid)
  metadata['projects'][projects[3]]['state']='ready';metadata['generation']=str(uuid.uuid4());engine.save(metadata)
  reload_until(3,notify=False);check(0);assert process.pid==auto_pid
  stop(signal.SIGTERM)
  start()
  watched=data/'account-meta';moved=data/'account-meta.watch-lost'
  try:
   watched.rename(moved)
   process.wait(timeout=10)
   # A controlled error exit, rather than a signal/crash or a silently live reader.
   assert process.returncode>0 and not socket_path.exists()
   process=None
  finally:
   if moved.exists():moved.rename(watched)
  print('lost_watch_shutdown=true sigterm_shutdown=true automatic_reload=true rust_shared_static_binding=true wrong_sibling_denied=true whole_pool_denied=true fresh_state=true generation_fenced=true trusted_reload=true new_project_requires_restart=false production_ready=false')
 finally:
  if process is not None and process.poll() is None:
   process.send_signal(signal.SIGINT)
   try:process.wait(timeout=10)
   except subprocess.TimeoutExpired:process.kill();process.wait(timeout=5)
  if log is not None:log.close()
  failed=False
  targets=[line.split()[4] for line in pathlib.Path('/proc/self/mountinfo').read_text().splitlines() if line.split()[4].startswith(str(root)+'/')]
  for target in sorted(targets,key=lambda p:(0 if p.startswith(str(root/'data/projects')+'/') else 1,-p.count('/'))):
   try:unmount(target)
   except Exception:failed=True
  if failed:raise RuntimeError('Lab mount cleanup incomplete; preserving private fixture')
  shutil.rmtree(root)
if __name__=='__main__':main()
