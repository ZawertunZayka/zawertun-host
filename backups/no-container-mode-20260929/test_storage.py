import unittest, tempfile, pathlib, sys, os, zipfile
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
try: from storage import fileop
except ImportError: fileop=None
class StorageTests(unittest.TestCase):
 def setUp(self):
  self.t=tempfile.TemporaryDirectory(); self.root=pathlib.Path(self.t.name)
  # Test operations as the unprivileged container account; some sandbox filesystems
  # reject chown(1000) even when the test process has an effective root uid.
  self.euid_patch=patch('storage.os.geteuid',return_value=1000); self.euid_patch.start()
 def tearDown(self): self.euid_patch.stop(); self.t.cleanup()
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
  fileop(self.root,{'op':'delete','path':'site/b.txt'})
 def test_hardlink_and_symlink_write(self):
  self.assertIsNotNone(fileop,'safe file operations must exist')
  (self.root/'x').write_text('original'); os.link(self.root/'x', self.root/'y')
  fileop(self.root,{'op':'write','path':'y','content':'new'})
  self.assertEqual((self.root/'x').read_text(),'original')
  (self.root/'l').symlink_to('/etc/passwd')
  with self.assertRaises(OSError): fileop(self.root,{'op':'read','path':'l'})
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
if __name__=='__main__': unittest.main()
