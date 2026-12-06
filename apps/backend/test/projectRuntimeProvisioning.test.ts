import {test} from 'node:test';
import assert from 'node:assert/strict';
import {provisionProjectRuntime} from '../src/projectRuntimeProvisioning.js';
const id='123e4567-e89b-42d3-a456-426614174000',owner='223e4567-e89b-42d3-a456-426614174000';
const generation='323e4567-e89b-42d3-a456-426614174000',cid='c'.repeat(64),networkId='b'.repeat(64),imageId='sha256:'+'a'.repeat(64);
function fixture(){
 const events:string[]=[],state={lookupError:false,networkMissing:false,networkError:false,networkChanged:false,wrongIdentity:false,wrongImage:false,wrongNetwork:false,blankInitialNetwork:false,missingInitialNetwork:false,blankRunningNetwork:false,initialStatus:'created',startError:false,createError:false,claimError:null as unknown,completeError:null as unknown,previousContainerId:null as string|null,previousMissing:false,previousWrongIdentity:false,previousRemoveError:false};
 let spec:any,claim:any,running=false,networkReads=0;
 const inspect=async()=>{events.push('inspect');return {Id:cid,Name:'/zh-p-'+(state.wrongIdentity?owner:id),Image:state.wrongImage?'sha256:'+'d'.repeat(64):imageId,Config:{Labels:spec.Labels},State:{Running:running,Status:running?'running':state.initialStatus},NetworkSettings:{Networks:{['zh-net-'+id]:{NetworkID:state.wrongNetwork?'f'.repeat(64):!running&&state.missingInitialNetwork?undefined:((!running&&state.blankInitialNetwork)||(running&&state.blankRunningNetwork))?'':networkId}}}};};
 const container={id:cid,inspect,start:async()=>{events.push('start');if(state.startError)throw new Error('daemon Env=private-secret');running=true;},remove:async()=>{events.push('remove-created');}};
 const docker={getImage:()=>({inspect:async()=>{events.push('image');if(state.lookupError)throw new Error('private daemon image detail');return {Id:imageId};}}),getNetwork:(name:string)=>({inspect:async()=>{events.push('network');networkReads++;if(state.networkMissing)throw Object.assign(new Error(),{statusCode:404});return {Id:state.networkChanged&&networkReads>1?'e'.repeat(64):networkId,Name:name,Driver:'bridge',Internal:true,Labels:{'zawertun.project':id},Options:{'com.docker.network.bridge.name':'zh'+id.replaceAll('-','').slice(0,10)}};},connect:async({Container}:{Container:string})=>{events.push('connect:'+Container);if(state.networkError)throw new Error('uncertain network mutation');}}),getContainer:(reference:string)=>({inspect:async()=>{events.push('inspect-old:'+reference);if(state.previousMissing)throw Object.assign(new Error(),{statusCode:404});return {Id:reference,Name:'/zh-p-'+id,Config:{Labels:{'zawertun.project':id,'zawertun.owner':state.previousWrongIdentity?id:owner}}};},remove:async()=>{events.push('remove-old:'+reference);if(state.previousRemoveError)throw new Error('unknown remove outcome');}}),createNetwork:async()=>{events.push('create-network');state.networkMissing=false;},createContainer:async(input:any)=>{events.push('create');spec=input;if(state.createError)throw new Error('accepted request then lost response');return container;}};
 const configurations={begin:async(...args:any[])=>{events.push('begin');claim=args;if(state.claimError)throw state.claimError;return {generation,previousContainerId:state.previousContainerId};},complete:async(...args:any[])=>{events.push('complete');assert.deepEqual(args,[id,generation,cid]);if(state.completeError)throw state.completeError;},uncertain:async(...args:any[])=>{events.push('uncertain');assert.deepEqual(args,[id,generation]);}};
 const project={id,user_id:owner,runtime:'php',slug:'school-site',memory_mb:128};
 const run=(start=true,override:Partial<typeof project>={},requestedPackages:string[]=[],restore=false,replaceExisting=false)=>provisionProjectRuntime({...project,...override},requestedPackages,{start,restore,replaceExisting},{docker:docker as any,configurations:configurations as any,imageFor:async runtime=>{events.push('resolve');return 'zawertun/'+runtime+':local';},nanoCpus:250000000,pidsLimit:64,logConfig:{Type:'json-file',Config:{'max-size':'5m','max-file':'2'}},settle:async()=>{events.push('settle');}});
 return {run,state,events,spec:()=>spec,claim:()=>claim};
}
test('real workflow persists independent pins before creating by immutable image ID',async()=>{
 const f=fixture();await f.run();
 assert.deepEqual(f.events,['resolve','image','network','connect:zh-caddy','connect:zh-mariadb','network','begin','create','inspect','start','settle','inspect','complete']);
 assert.equal(f.spec().Image,imageId);assert.equal(f.spec().Labels['zawertun.approved-image-ref'],'zawertun/php:local');
 assert.deepEqual(f.claim(),[id,owner,{runtime:'php',slug:'school-site',memoryMb:128,nanoCpus:250000000,pidsLimit:64,imageId,networkId},{restore:false,start:true}]);
 assert.equal(f.spec().HostConfig.MemorySwap,134217728);assert.equal(f.spec().HostConfig.RestartPolicy.Name,'unless-stopped');
});
test('missing project network is independently created and inspected before the claim',async()=>{
 const f=fixture();f.state.networkMissing=true;await f.run();assert.ok(f.events.indexOf('create-network')<f.events.indexOf('begin'));assert.equal(f.claim()[2].networkId,networkId);
});
test('restore and legacy Docker static retain stopped provisioning without starting PHP',async()=>{
 for(const runtime of ['php','static']){
  const f=fixture();await f.run(false,{runtime},[],true);assert.ok(!f.events.includes('start'));assert.ok(!f.events.includes('settle'));assert.deepEqual(f.claim()[3],{restore:true,start:false});assert.equal(f.spec().Labels['zawertun.approved-image-ref'],'zawertun/'+runtime+':local');
 }
});
test('ordinary stopped provisioning never inherits the operator restore bypass',async()=>{
 const f=fixture();await f.run(false);assert.deepEqual(f.claim()[3],{restore:false,start:false});assert.ok(!f.events.includes('start'));
 const invalid=fixture();await assert.rejects(invalid.run(true,{},[],true),{code:'RUNTIME_CONFIGURATION_INVALID'});assert.deepEqual(invalid.events,[]);
});
test('replacement removes only the fresh claim immutable ID after ownership verification',async()=>{
 const f=fixture(),previous='d'.repeat(64);f.state.previousContainerId=previous;
 await f.run(true,{},[],false,true);
 assert.ok(f.events.indexOf('begin')<f.events.indexOf('inspect-old:'+previous));
 assert.ok(f.events.indexOf('inspect-old:'+previous)<f.events.indexOf('remove-old:'+previous));
 assert.ok(f.events.indexOf('remove-old:'+previous)<f.events.indexOf('create'));
 assert.deepEqual(f.events.filter(event=>event.startsWith('remove-old:')),['remove-old:'+previous]);
});
test('fresh claim rejection leaves the previous runtime intact before replacement',async()=>{
 const f=fixture();f.state.previousContainerId='d'.repeat(64);f.state.claimError=Object.assign(new Error(),{code:'RUNTIME_CONFIGURATION_PROJECT_STATE'});
 await assert.rejects(f.run(true,{},[],false,true),{code:'RUNTIME_CONFIGURATION_PROJECT_STATE'});
 assert.ok(!f.events.some(event=>event.startsWith('inspect-old:')||event.startsWith('remove-old:')));assert.ok(!f.events.includes('create'));
});
test('replacement never removes foreign identity or creates after an ambiguous removal',async()=>{
 for(const foreign of [true,false]){
  const f=fixture();f.state.previousContainerId='d'.repeat(64);f.state.previousWrongIdentity=foreign;f.state.previousRemoveError=!foreign;
  await assert.rejects(f.run(true,{},[],false,true),{code:'RUNTIME_CONFIGURATION_UNCERTAIN'});
  assert.equal(f.events.some(event=>event.startsWith('remove-old:')),!foreign);assert.ok(!f.events.includes('create'));assert.equal(f.events.at(-1),'uncertain');
 }
});
test('missing pinned previous runtime has no broad name fallback and restore never replaces by default',async()=>{
 const f=fixture();f.state.previousContainerId='d'.repeat(64);f.state.previousMissing=true;await f.run(true,{},[],false,true);
 assert.ok(f.events.includes('inspect-old:'+'d'.repeat(64)));assert.ok(!f.events.some(event=>event.startsWith('remove-old:')));assert.ok(f.events.includes('complete'));
 const restore=fixture();restore.state.previousContainerId='d'.repeat(64);await restore.run(false,{},[],true);assert.ok(!restore.events.some(event=>event.startsWith('inspect-old:')||event.startsWith('remove-old:')));
});
test('unavailable approved lookup is sanitized before any database or network mutation',async()=>{
 const f=fixture();f.state.lookupError=true;await assert.rejects(f.run(),(error:any)=>error.code==='PROJECT_RUNTIME_POLICY_UNAVAILABLE'&&!error.message.includes('private')&&!error.cause);assert.deepEqual(f.events,['resolve','image']);
});
test('network mutation ambiguity and network identity drift prevent general project rollback',async()=>{
 for(const drift of [false,true]){
  const f=fixture();f.state.networkError=!drift;f.state.networkChanged=drift;await assert.rejects(f.run(),{code:'RUNTIME_CONFIGURATION_UNCERTAIN'});assert.ok(!f.events.includes('begin'));assert.ok(!f.events.includes('create'));
 }
});
test('blocked or conflicting claim cannot create or remove containers',async()=>{
 const f=fixture();f.state.claimError=Object.assign(new Error('private row'),{code:'RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED'});await assert.rejects(f.run(),{code:'RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED'});assert.ok(!f.events.includes('create'));assert.ok(!f.events.includes('remove-created'));
});
test('unknown initial claim and unknown create outcomes are retained for independent recovery',async()=>{
 const f=fixture();f.state.claimError=new Error('private SQL parameters');await assert.rejects(f.run(),{code:'RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN'});assert.ok(!f.events.includes('create'));
 const g=fixture();g.state.createError=true;await assert.rejects(g.run(),{code:'RUNTIME_CONFIGURATION_UNCERTAIN'});assert.ok(!g.events.includes('remove-created'));assert.equal(g.events.at(-1),'uncertain');
});
test('own failed runtime can be removed by its immutable handle; unknown ownership never is',async()=>{
 for(const foreign of [false,true]){
  const f=fixture();f.state.wrongIdentity=foreign;f.state.startError=!foreign;
  await assert.rejects(f.run(),(error:any)=>error.code==='RUNTIME_CONFIGURATION_UNCERTAIN'&&!error.message.includes('private-secret')&&!error.cause);
  assert.equal(f.events.includes('remove-created'),!foreign);assert.equal(f.events.at(-1),'uncertain');
 }
});
test('image or network drift is refused before any start',async()=>{
 for(const field of ['wrongImage','wrongNetwork'] as const){
  const f=fixture();f.state[field]=true;await assert.rejects(f.run(),{code:'RUNTIME_CONFIGURATION_UNCERTAIN'});assert.ok(!f.events.includes('start'));assert.ok(!f.events.includes('complete'));assert.ok(f.events.includes('remove-created'));
 }
});
test('only never-started containers may have an empty initial network ID',async()=>{
 for(const field of ['blankInitialNetwork','missingInitialNetwork'] as const){
  const f=fixture();f.state[field]=true;await f.run();assert.ok(f.events.includes('complete'));assert.equal(f.claim()[2].networkId,networkId);
 }
 const restored=fixture();restored.state.blankInitialNetwork=true;await restored.run(false,{},[],true);assert.ok(restored.events.includes('complete'));assert.ok(!restored.events.includes('start'));assert.equal(restored.claim()[2].networkId,networkId);
 const running=fixture();running.state.blankInitialNetwork=true;running.state.blankRunningNetwork=true;await assert.rejects(running.run(),{code:'RUNTIME_CONFIGURATION_UNCERTAIN'});assert.ok(!running.events.includes('complete'));assert.ok(running.events.includes('remove-created'));
 const exited=fixture();exited.state.blankInitialNetwork=true;exited.state.initialStatus='exited';await assert.rejects(exited.run(false),{code:'RUNTIME_CONFIGURATION_UNCERTAIN'});assert.ok(!exited.events.includes('complete'));
});
test('unknown committed completion never cleans runtime; known rejected completion can clean own ID',async()=>{
 for(const code of ['RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN','RUNTIME_CONFIGURATION_CONFLICT','RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED','RUNTIME_CONFIGURATION_DRIFT']){
  const f=fixture();f.state.completeError=Object.assign(new Error('private committed row'),{code});await assert.rejects(f.run(),{code:'RUNTIME_CONFIGURATION_UNCERTAIN'});assert.equal(f.events.includes('remove-created'),code!=='RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN');assert.equal(f.events.at(-1),'uncertain');
 }
});
test('malformed project identity, slug or package commands are rejected before all effects',async()=>{
 for(const [override,pkgs] of [[{id:'../project'},[]],[{slug:'bad;command'},[]],[{},['curl;bad']]] as const){
  const f=fixture();await assert.rejects(f.run(true,override,[...pkgs]),{code:'RUNTIME_CONFIGURATION_INVALID'});assert.deepEqual(f.events,[]);
 }
});
