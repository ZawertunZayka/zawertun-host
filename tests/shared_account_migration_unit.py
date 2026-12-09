#!/usr/bin/env python3
import pathlib,sys,tempfile,unittest,uuid
from types import SimpleNamespace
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
 def offline_check(self,docker_state,outputs):
  states=[SimpleNamespace(returncode=3,stdout='inactive\n'),SimpleNamespace(returncode=docker_state[0],stdout=docker_state[1])]
  return patch.object(migration.subprocess,'run',side_effect=states),patch.object(migration,'run',side_effect=outputs)
 def test_running_container_refused(self):
  commands,inventory=self.offline_check((0,'active\n'),['container'])
  with patch.object(migration.os,'geteuid',return_value=0),commands,inventory as call:
   with self.assertRaises(PoolRecoveryRequired):migration.require_offline()
   call.assert_called_once_with(['docker','ps','-q'])
 def test_active_docker_empty_inventory_accepted(self):
  commands,inventory=self.offline_check((0,'active\n'),['',''])
  with patch.object(migration.os,'geteuid',return_value=0),commands,inventory as call:
   migration.require_offline()
   self.assertEqual(call.call_args_list[0].args[0],['docker','ps','-q'])
 def test_inactive_docker_never_socket_activated(self):
  commands,inventory=self.offline_check((3,'inactive\n'),['',''])
  with patch.object(migration.os,'geteuid',return_value=0),commands,inventory as call:
   migration.require_offline()
   self.assertEqual(call.call_args_list[0].args[0],['ctr','-n','moby','tasks','list','-q'])
   self.assertTrue(all(c.args[0][0]!='docker' for c in call.call_args_list))
 def test_failed_docker_live_restore_task_refused(self):
  commands,inventory=self.offline_check((3,'failed\n'),['live-task'])
  with patch.object(migration.os,'geteuid',return_value=0),commands,inventory:
   with self.assertRaises(PoolRecoveryRequired):migration.require_offline()
 def test_lingering_scope_refused(self):
  commands,inventory=self.offline_check((3,'inactive\n'),['','docker-123.scope loaded active running'])
  with patch.object(migration.os,'geteuid',return_value=0),commands,inventory:
   with self.assertRaises(PoolRecoveryRequired):migration.require_offline()
 def test_unknown_docker_state_refused_without_inventory(self):
  commands,inventory=self.offline_check((4,'unknown\n'),[])
  with patch.object(migration.os,'geteuid',return_value=0),commands,inventory as call:
   with self.assertRaises(PoolRecoveryRequired):migration.require_offline()
   call.assert_not_called()
 def test_inventory_error_fails_closed(self):
  commands,inventory=self.offline_check((3,'inactive\n'),[FileNotFoundError('ctr')])
  with patch.object(migration.os,'geteuid',return_value=0),commands,inventory:
   with self.assertRaises(FileNotFoundError):migration.require_offline()
 def test_malformed_identity_before_side_effects(self):
  with tempfile.TemporaryDirectory() as temp:
   engine=SharedAccountStorage(temp)
   with self.assertRaises(ValueError):migration.check_legacy(engine,'../escape',str(uuid.uuid4()))
   self.assertEqual(list(pathlib.Path(temp).iterdir()),[])
if __name__=='__main__':unittest.main()
