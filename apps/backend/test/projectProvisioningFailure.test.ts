import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reconcileProvisioningFailure} from '../src/projectProvisioningFailure.js';
function actions(){
 const calls:string[]=[];
 return {calls,rollback:async()=>{calls.push('rollback');},reconcileProxy:async()=>{calls.push('proxy');},cleanupPending:()=>{calls.push('cleanup-pending');},proxyPending:()=>{calls.push('proxy-pending');},preserved:()=>{calls.push('preserved');}};
}
test('lost runtime/DB acknowledgements preserve files and reservations while reconciling proxy',async()=>{
 for(const code of ['RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN','RUNTIME_CONFIGURATION_UNCERTAIN','RUNTIME_CONFIGURATION_DRIFT','SFTP_CONFIGURATION_UNCERTAIN']){
  const io=actions();
  assert.deepEqual(await reconcileProvisioningFailure({runtimeConfirmed:false,finalizationAttempted:false},Object.assign(new Error('private-driver-value'),{code}),io),{preserved:true});
  assert.deepEqual(io.calls,['preserved','proxy']);
 }
});
test('confirmed runtime or attempted public commit is never erased after a later failure',async()=>{
 for(const phase of [{runtimeConfirmed:true,finalizationAttempted:false},{runtimeConfirmed:false,finalizationAttempted:true}]){
  const io=actions();io.reconcileProxy=async()=>{io.calls.push('proxy');throw new Error('unavailable');};
  await reconcileProvisioningFailure(phase,new Error('lost commit response'),io);
  assert.deepEqual(io.calls,['preserved','proxy','proxy-pending']);
 }
});
test('known pre-runtime failure still rolls back and reports incomplete cleanup',async()=>{
 const io=actions();io.rollback=async()=>{io.calls.push('rollback');throw new Error('cleanup incomplete');};
 assert.deepEqual(await reconcileProvisioningFailure({runtimeConfirmed:false,finalizationAttempted:false},Object.assign(new Error('lookup refused'),{code:'PROJECT_RUNTIME_POLICY_UNAVAILABLE'}),io),{preserved:false});
 assert.deepEqual(io.calls,['rollback','cleanup-pending','proxy']);
});
