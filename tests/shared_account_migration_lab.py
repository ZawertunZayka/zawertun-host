#!/usr/bin/env python3
"""Disposable CI-only real loop/ext4 migration + prepublication rollback proof."""
import os,pathlib,shutil,sys,tempfile,uuid
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
from shared_account_pool import require_lab,command
from shared_account_storage import SharedAccountStorage,tree_sha,MIB
from storage import create_image,mount_image
from migrate_shared_account import prepare,rollback,commit,service_lock

def main():
 require_lab();root=pathlib.Path(tempfile.mkdtemp(prefix='zsti-migrate-lab-'));os.chmod(root,0o700)
 owner,project=str(uuid.uuid4()),str(uuid.uuid4())
 try:
  (root/'images').mkdir(mode=0o700);(root/'projects').mkdir(mode=0o700)
  image=root/'images'/(project+'.img');target=root/'projects'/project;target.mkdir(mode=0o700)
  create_image(image,64*MIB);os.chmod(image,0o600);mount_image(image,target)
  os.chown(target,23001,23001);os.chmod(target,0o750)
  (target/'index.html').write_bytes(b'unchanged sample\n'*65536);os.chown(target/'index.html',23001,23001)
  os.link(target/'index.html',target/'hardlink');os.symlink('index.html',target/'link')
  os.setxattr(target,'user.migration-test',b'preserved')
  original=tree_sha(target);original_inode=(target/'index.html').stat().st_ino
  engine=SharedAccountStorage(root,max_quota_mib=64,free_reserve_mib=1)
  with service_lock(engine):
   prepare(engine,owner,project)
   assert tree_sha(target)==original
   assert os.getxattr(target,'user.migration-test')==b'preserved'
   assert (target/'index.html').stat().st_ino==original_inode
   rollback(engine)
   assert tree_sha(target)==original and image.exists()
   assert not engine.image(owner).exists()
   # A crash-equivalent failure after bind, before manifest publication,
   # must leave an explicit journal and support prepublication rollback.
   with patch.object(engine,'save',side_effect=RuntimeError('injected metadata failure')):
    try:prepare(engine,owner,project)
    except RuntimeError:pass
    else:raise AssertionError('Fault injection did not fail')
   assert (root/'.account-migration.pending').exists()
   rollback(engine);assert tree_sha(target)==original
   prepare(engine,owner,project);commit(engine)
  assert not (root/'.account-migration.pending').exists()
  assert tree_sha(target)==original and not image.exists()
  assert (target/'hardlink').stat().st_ino==(target/'index.html').stat().st_ino
  command('umount',str(target));command('umount',str(engine.pool(owner)))
  # Simulate fresh broker assembly after a restart, without creating any data.
  engine.restore_accounts()
  assert tree_sha(target)==original
  assert engine.resolve_project(owner,project)[1]==23001
  print('legacy_account_migration=true rollback=true inode_hardlink_xattr_preserved=true remount=true production_ready=false')
 finally:
  failed=False
  targets=[line.split()[4] for line in pathlib.Path('/proc/self/mountinfo').read_text().splitlines() if line.split()[4].startswith(str(root)+'/')]
  for value in sorted(targets,key=lambda p:(0 if p.startswith(str(root/'projects')+'/') else 1,-p.count('/'))):
   try:command('umount',value)
   except Exception:failed=True
  if failed:raise RuntimeError('Mount remains; refusing recursive cleanup')
  shutil.rmtree(root)
if __name__=='__main__':main()
