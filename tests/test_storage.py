import unittest, tempfile, pathlib, sys, os, zipfile, socket, socketserver, threading, uuid, json
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
try: import storage
except ImportError: storage=None
try: from storage import fileop
except ImportError: fileop=None
class StorageTests(unittest.TestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory(); self.root=pathlib.Path(self.t.name)
  # Test operations as the unprivileged container account; some sandbox filesystems
  # reject chown(1000) even when the test process has an effective root uid.
  self.euid_patch=patch('storage.os.geteuid',return_value=1000); self.euid_patch.start()
 def tearDown(self): self.euid_patch.stop(); self.t.cleanup()
 def test_pending_migration_fences_admission(self):
  with patch.object(storage,'BASE',self.root):
   self.assertEqual(storage.dispatch({'op':'health'}),{'ok':True})
   (self.root/'.account-migration.pending').write_text('{}')
   self.assertEqual(storage.dispatch({'op':'health'}),{'ok':False,'maintenance':True})
   with self.assertRaises(RuntimeError):storage.dispatch({'op':'host-usage'})
 def test_paths_and_symlinks(self):
  self.assertIsNotNone(fileop,'safe file operations must exist')
  for p in ['../','../../etc/passwd','/etc/passwd','a/../b','a\\b']:
   with self.assertRaises(ValueError): fileop(self.root,{'op':'read','path':p})
  (self.root/'link').symlink_to('/etc')
  with self.assertRaises(OSError): fileop(self.root,{'op':'read','path':'link/passwd'})
 def test_file_lifecycle(self):
  self.assertIsNotNone(fileop,'safe file operations must exist')
  fileop(self.root,{'op':'mkdir','path':'site'})
  fileop(self.root,{'op':'write','path':'site/a.txt','content':'hello'})
  self.assertEqual(fileop(self.root,{'op':'read','path':'site/a.txt'})['content'],'hello')
  fileop(self.root,{'op':'rename','path':'site/a.txt','to':'site/b.txt'})
  listed=fileop(self.root,{'op':'list','path':'site'})['files'][0]
  self.assertEqual(listed['name'],'b.txt')
  self.assertIsInstance(listed['modified'],(int,float))
  fileop(self.root,{'op':'mkdir','path':'archive'})
  fileop(self.root,{'op':'rename','path':'site/b.txt','to':'archive/b.txt'})
  self.assertEqual(fileop(self.root,{'op':'list','path':'site'})['files'],[])
  self.assertEqual(fileop(self.root,{'op':'read','path':'archive/b.txt'})['content'],'hello')
  fileop(self.root,{'op':'delete','path':'archive/b.txt'})
 def test_hardlink_and_symlink_write(self):
  self.assertIsNotNone(fileop,'safe file operations must exist')
  (self.root/'x').write_text('original'); os.link(self.root/'x', self.root/'y')
  fileop(self.root,{'op':'write','path':'y','content':'new'})
  self.assertEqual((self.root/'x').read_text(),'original')
  (self.root/'l').symlink_to('/etc/passwd')
  with self.assertRaises(OSError): fileop(self.root,{'op':'read','path':'l'})
 def test_read_returns_only_requested_representation_and_bounds_editor_memory(self):
  binary=b'\xa5'*(3*storage.MIB)
  (self.root/'binary.bin').write_bytes(binary)
  result=fileop(self.root,{'op':'read','path':'binary.bin','format':'base64'})
  self.assertEqual(set(result),{'base64'})
  self.assertEqual(storage.base64.b64decode(result['base64']),binary)
  with self.assertRaisesRegex(ValueError,'Editor file limit'):
   fileop(self.root,{'op':'read','path':'binary.bin'})
  (self.root/'small.bin').write_bytes(b'\xff')
  with self.assertRaisesRegex(ValueError,'not UTF-8 text'):
   fileop(self.root,{'op':'read','path':'small.bin'})
  (self.root/'small.txt').write_text('Polski tekst ąę €')
  self.assertEqual(fileop(self.root,{'op':'read','path':'small.txt'}),{'content':'Polski tekst ąę €'})
 def test_extracts_zip_safely_and_rejects_escape(self):
  archive=self.root/'site.zip'
  with zipfile.ZipFile(archive,'w') as z:
   z.writestr('index.php','<?php echo "ok"; ?>')
   z.writestr('assets/css/site.css','body{}')
  result=fileop(self.root,{'op':'extract','path':'site.zip'})
  self.assertEqual(result['directory'],'site')
  self.assertEqual((self.root/'site/index.php').read_text(),'<?php echo "ok"; ?>')
  bad=self.root/'bad.zip'
  with zipfile.ZipFile(bad,'w') as z: z.writestr('../escape.txt','no')
  with self.assertRaises(ValueError): fileop(self.root,{'op':'extract','path':'bad.zip'})
  self.assertFalse((self.root/'escape.txt').exists())
 def test_root_zip_extraction_sets_directory_permissions_through_open_fd(self):
  archive=self.root/'nested.zip'
  with zipfile.ZipFile(archive,'w') as package: package.writestr('folder/site/index.html','hello')
  with patch.object(storage.os,'geteuid',return_value=0), patch.object(storage.os,'fchown'):
   fileop(self.root,{'op':'extract','path':'nested.zip'})
  self.assertEqual((self.root/'nested/folder/site/index.html').read_text(),'hello')
  self.assertEqual((self.root/'nested/folder').stat().st_mode & 0o777,0o755)

 def storage_request(self,method,path):
  ident='123e4567-e89b-42d3-a456-426614174000';project_root=self.root/'projects'/ident;project_root.mkdir(parents=True,exist_ok=True)
  sockpath=str(self.root/f'storage-{uuid.uuid4().hex}.sock');server=socketserver.UnixStreamServer(sockpath,storage.StorageHandler)
  old_base=storage.BASE;storage.BASE=self.root
  thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
  try:
   with patch('storage.os.path.ismount',return_value=True):
    client=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);client.settimeout(2);client.connect(sockpath)
    client.sendall(f'{method} {path} HTTP/1.0\r\nHost: test\r\nConnection: close\r\n\r\n'.encode())
    result=b''
    while True:
     chunk=client.recv(65536)
     if not chunk:break
     result+=chunk
    client.close()
   headers,body=result.split(b'\r\n\r\n',1)
   return headers.decode('latin1'),body
  finally:
   server.shutdown();server.server_close();thread.join(timeout=2);storage.BASE=old_base
 def test_public_static_get_serves_root_index_and_nested_asset(self):
  ident='123e4567-e89b-42d3-a456-426614174000';project_root=self.root/'projects'/ident;project_root.mkdir(parents=True)
  (project_root/'index.html').write_text('<h1>Static</h1>');(project_root/'assets').mkdir();(project_root/'assets/app.js').write_text('console.log(1)')
  headers,body=self.storage_request('GET',f'/public/{ident}/')
  self.assertIn('200 OK',headers);self.assertIn('Content-Type: text/html',headers);self.assertIn('nosniff',headers.lower());self.assertEqual(body,b'<h1>Static</h1>')
  headers,body=self.storage_request('GET',f'/public/{ident}/assets/app.js')
  self.assertIn('200 OK',headers);self.assertIn('application/javascript',headers);self.assertEqual(body,b'console.log(1)')
 def test_hardlinked_inputs_refused_for_static_editor_download_and_extract(self):
  ident='123e4567-e89b-42d3-a456-426614174000'
  project=self.root/'projects'/ident
  project.mkdir(parents=True)
  archive=self.root/'outside.zip'
  with zipfile.ZipFile(archive,'w') as z: z.writestr('page.txt','fixture')
  os.link(archive,project/'index.html')
  os.link(archive,project/'site.zip')
  for method,path in [('GET',''),('HEAD','site.zip')]:
   headers,body=self.storage_request(method,f'/public/{ident}/{path}')
   self.assertIn('404',headers)
   self.assertEqual(body,b'')
  for op in [{'op':'read'},{'op':'read','format':'base64'},{'op':'extract'}]:
   with self.assertRaises(ValueError):fileop(project,{**op,'path':'site.zip'})
  self.assertFalse((project/'site').exists())
 def test_directory_index_uses_html_mime_and_bounded_stream(self):
  ident='123e4567-e89b-42d3-a456-426614174000'
  directory=self.root/'projects'/ident/'docs.js'
  directory.mkdir(parents=True)
  page=directory/'index.html'
  page.write_bytes(b'page')
  original=storage.open_static_file
  def grow(*args):
   result=original(*args)
   with page.open('ab') as stream:stream.write(b'new')
   return result
  with patch.object(storage,'open_static_file',grow):
   headers,body=self.storage_request('GET',f'/public/{ident}/docs.js/')
  self.assertIn('Content-Type: text/html',headers)
  self.assertIn('Content-Length: 4',headers)
  self.assertEqual(body,b'page')
 def test_public_static_head_has_content_length_and_no_body(self):
  ident='123e4567-e89b-42d3-a456-426614174000';project_root=self.root/'projects'/ident;project_root.mkdir(parents=True);(project_root/'index.html').write_bytes(b'hello')
  headers,body=self.storage_request('HEAD',f'/public/{ident}/')
  self.assertIn('200 OK',headers);self.assertIn('Content-Length: 5',headers);self.assertEqual(body,b'')
 def test_public_static_rejects_traversal_symlinks_and_missing_files(self):
  ident='123e4567-e89b-42d3-a456-426614174000';project_root=self.root/'projects'/ident;project_root.mkdir(parents=True)
  (project_root/'link').symlink_to('/etc/passwd');(project_root/'assets').mkdir();(project_root/'assets'/'escape').symlink_to('/etc')
  for path in [f'/public/{ident}/%2e%2e/etc/passwd',f'/public/{ident}/link',f'/public/{ident}/assets/escape/passwd',f'/public/{ident}/missing.txt']:
   headers,_=self.storage_request('GET',path);self.assertIn('404',headers)
 def test_public_static_never_exposes_hidden_configuration_or_repository(self):
  ident='123e4567-e89b-42d3-a456-426614174000';project_root=self.root/'projects'/ident;project_root.mkdir(parents=True)
  (project_root/'.env').write_text('private configuration')
  (project_root/'.git').mkdir();(project_root/'.git/config').write_text('private repository')
  (project_root/'assets').mkdir();(project_root/'assets/.secret').write_text('private nested file')
  for suffix in ['.env','%2eenv','.git/config','assets/.secret']:
   headers,body=self.storage_request('GET',f'/public/{ident}/{suffix}')
   self.assertIn('404',headers)
   self.assertEqual(body,b'')
 def test_public_static_rejects_fifo_and_uses_binary_mime_for_unknown_extensions(self):
  ident='123e4567-e89b-42d3-a456-426614174000';project_root=self.root/'projects'/ident;project_root.mkdir(parents=True)
  os.mkfifo(project_root/'pipe');(project_root/'asset.bin').write_bytes(b'bytes')
  headers,_=self.storage_request('GET',f'/public/{ident}/pipe');self.assertIn('404',headers)
  headers,body=self.storage_request('GET',f'/public/{ident}/asset.bin');self.assertIn('200 OK',headers);self.assertIn('application/octet-stream',headers);self.assertEqual(body,b'bytes')
 def test_public_static_never_executes_php_and_uses_nosniff(self):
  ident='123e4567-e89b-42d3-a456-426614174000';project_root=self.root/'projects'/ident;project_root.mkdir(parents=True);source=b'<?php echo "not executed"; ?>';(project_root/'index.php').write_bytes(source)
  headers,body=self.storage_request('GET',f'/public/{ident}/index.php')
  self.assertIn('200 OK',headers);self.assertIn('application/octet-stream',headers);self.assertIn('nosniff',headers.lower());self.assertEqual(body,source)
 def test_public_static_rejects_non_get_head_and_invalid_uuid(self):
  ident='123e4567-e89b-42d3-a456-426614174000'
  headers,_=self.storage_request('POST',f'/public/{ident}/')
  self.assertIn('405',headers)
  headers,_=self.storage_request('GET','/public/not-a-uuid/index.html')
  self.assertIn('404',headers)

class StorageLifecycleTests(unittest.TestCase):
 def setUp(self):
  temporary=tempfile.TemporaryDirectory()
  self.addCleanup(temporary.cleanup)
  self.base=pathlib.Path(temporary.name)
  self.ident=str(uuid.uuid4())
  self.owner=str(uuid.uuid4())
  override=patch.object(storage,'BASE',self.base)
  override.start()
  self.addCleanup(override.stop)
  self.root,self.image=storage.location(self.ident)
  self.root.mkdir(parents=True)
  self.image.parent.mkdir()
  self.archive=self.base/'archived'
  self.archive.mkdir()

 def test_file_operation_remounts_existing_image(self):
  self.image.touch()
  with patch.object(storage.os.path,'ismount',return_value=False), patch.object(storage,'mount') as mount:
   self.assertEqual(storage.dispatch({'op':'list','id':self.ident}),{'files':[]})
  mount.assert_called_once_with(self.ident)

 def test_archive_releases_active_budget_and_preserves_legacy_archives(self):
  with self.image.open('wb') as handle:
   handle.truncate(64*storage.MIB)
  legacy=self.archive/(str(uuid.uuid4())+'.img')
  legacy.touch()
  storage.dispatch({'op':'archive','id':self.ident,'archive_owner':self.owner,'archive_limit_mb':64})
  self.assertEqual(storage.image_bytes(self.image.parent),0)
  self.assertEqual(storage.image_bytes(self.archive),64*storage.MIB)
  marker=self.archive/(self.ident+'.retired')
  self.assertEqual(storage.archive_metadata(marker),(self.owner,64*storage.MIB))
  self.assertEqual(storage.expire_archives(marker.stat().st_mtime+29*86400),0)
  self.assertEqual(storage.expire_archives(marker.stat().st_mtime+31*86400),1)
  self.assertTrue(legacy.exists())

 def test_archive_budget_evicts_only_oldest_archive_for_same_owner(self):
  old_id=str(uuid.uuid4());other_id=str(uuid.uuid4());other_owner=str(uuid.uuid4())
  for ident,owner in ((old_id,self.owner),(other_id,other_owner)):
   image=self.archive/(ident+'.img');image.write_bytes(b'x'*(2*storage.MIB))
   marker=self.archive/(ident+'.retired')
   marker.write_text(json.dumps({'owner':owner,'bytes':2*storage.MIB}))
  with self.image.open('wb') as handle: handle.truncate(64*storage.MIB)
  storage.dispatch({'op':'archive','id':self.ident,'archive_owner':self.owner,'archive_limit_mb':64})
  self.assertFalse((self.archive/(old_id+'.img')).exists())
  self.assertFalse((self.archive/(old_id+'.retired')).exists())
  self.assertTrue((self.archive/(other_id+'.img')).exists())
  self.assertTrue((self.archive/(other_id+'.retired')).exists())

 def test_failed_format_leaves_no_image(self):
  with patch.object(storage.subprocess,'run',side_effect=RuntimeError('format failed')):
   with self.assertRaisesRegex(RuntimeError,'format failed'):
    storage.create_image(self.image,storage.MIB)
  self.assertEqual(list(self.image.parent.iterdir()),[])

 def test_discard_is_idempotent(self):
  self.image.touch()
  for _ in range(2):
   storage.dispatch({'op':'discard','id':self.ident})
  self.assertFalse(self.image.exists())
  self.assertFalse(self.root.exists())
  self.assertEqual(list(self.archive.iterdir()),[])

class StorageConcurrencyTests(unittest.TestCase):
 def setUp(self):
  temporary=tempfile.TemporaryDirectory()
  self.addCleanup(temporary.cleanup)
  self.sockpath=str(pathlib.Path(temporary.name)/'storage.sock')

 def connect(self):
  client=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
  client.settimeout(2)
  client.connect(self.sockpath)
  self.addCleanup(client.close)
  return client

 def serve(self,server_type=storage.BoundedStorageServer):
  ready=threading.Event()
  class Handler(storage.StorageHandler):
   def setup(self):
    super().setup()
    ready.set()
  server=server_type(self.sockpath,Handler)
  thread=threading.Thread(target=server.serve_forever,daemon=True)
  thread.start()
  def close():
   server.shutdown();server.server_close();thread.join(timeout=2)
  self.addCleanup(close)
  return ready

 def test_stalled_post_does_not_block_health(self):
  ready=self.serve()
  stalled=self.connect()
  stalled.sendall(b'POST / HTTP/1.0\r\nContent-Length: 100\r\n\r\n{')
  self.assertTrue(ready.wait(1))
  client=self.connect()
  body=b'{"op":"health"}'
  client.sendall(b'POST / HTTP/1.0\r\nContent-Length: '+str(len(body)).encode()+b'\r\n\r\n'+body)
  response=b''
  while chunk:=client.recv(4096): response+=chunk
  self.assertIn(b'200 OK',response)
  self.assertIn(b'"ok": true',response)
  stalled.close()

 def test_saturated_worker_limit_rejects_extra_connection(self):
  class OneWorker(storage.BoundedStorageServer): max_workers=1
  ready=self.serve(OneWorker)
  stalled=self.connect()
  stalled.sendall(b'GET / HTTP/1.0\r\n')
  self.assertTrue(ready.wait(1))
  client=self.connect()
  self.assertIn(b'503 Service Unavailable',client.recv(4096))
  stalled.close()

 def test_idle_connection_times_out(self):
  with patch.object(storage,'REQUEST_TIMEOUT',0.1):
   ready=self.serve()
   client=self.connect()
   client.sendall(b'GET / HTTP/1.0\r\n')
   self.assertTrue(ready.wait(1))
   self.assertEqual(client.recv(4096),b'')

 def test_lifecycle_lock_does_not_block_health(self):
  with storage.LIFECYCLE_LOCK:
   result=[]
   thread=threading.Thread(target=lambda:result.append(storage.dispatch({'op':'health'})))
   thread.start();thread.join(timeout=1)
   self.assertFalse(thread.is_alive())
   self.assertEqual(result,[{'ok':True}])

if __name__=='__main__': unittest.main()
