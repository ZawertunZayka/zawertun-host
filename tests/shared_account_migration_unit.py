#!/usr/bin/env python3
import pathlib,sys,tempfile,unittest,uuid
from unittest.mock import patch
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'scripts'))
import migrate_shared_account as migration
from shared_account_storage import SharedAccountStorage,PoolRecoveryRequired
class MigrationValidation(unittest.TestCase):
 def test_no_root_refused(self):
  with patch.object(migration.os,'geteuid',return_value=1000),patch.object(migration.subprocess,'run') as command:
   with self.assertRaises(PermissionError):migration.require_offline()
   command.assert_not_called()
 def test_active_storage_refused(self):
  with patch.object(migration.os,'geteuid',return_value=0),patch.object(migration.subprocess,'run') as command:
   command.return_value.returncode=0;command.return_value.stdout='active\n'
   with self.assertRaises(PoolRecoveryRequired):migration.require_offline()
   self.assertEqual(command.call_count,1)
 def test_running_container_refused(self):
  with patch.object(migration.os,'geteuid',return_value=0),patch.object(migration.subprocess,'run') as command,patch.object(migration,'run',return_value='container'):
   command.return_value.returncode=3;command.return_value.stdout='inactive\n'
   with self.assertRaises(PoolRecoveryRequired):migration.require_offline()
 def test_malformed_identity_before_side_effects(self):
  with tempfile.TemporaryDirectory() as temp:
   engine=SharedAccountStorage(temp)
   with self.assertRaises(ValueError):migration.check_legacy(engine,'../escape',str(uuid.uuid4()))
   self.assertEqual(list(pathlib.Path(temp).iterdir()),[])
if __name__=='__main__':unittest.main()
