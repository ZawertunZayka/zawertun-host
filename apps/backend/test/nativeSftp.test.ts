import {test} from 'node:test';
import assert from 'node:assert/strict';
import {provisionNativeSftp} from '../src/nativeSftp.js';
const id='123e4567-e89b-42d3-a456-426614174000';
const owner='223e4567-e89b-42d3-a456-426614174000';
const cid='c'.repeat(64),networkId='b'.repeat(64),imageId='sha256:'+'a'.repeat(64),generation='323e4567-e89b-42d3-a456-426614174000';
function fixture(){
 const events:string[]=[],state={savedPort:null as number|null,claimError:null as unknown,completeError:null as unknown,wrongImage:false,wrongOwner:false,wrongBinding:false,startError:false,networkBridge:'zh-sftp',lookupError:false};
 let running=false,spec:any,claim:any;
 const inspect=async()=>{events.push('inspect');return {Id:cid,Image:state.wrongImage?'sha256:'+'d'.repeat(64):imageId,Name:'/zh-sftp-'+(state.wrongOwner?owner:id),Config:{Labels:{'zawertun.project':state.wrongOwner?owner:id}},State:{Running:running},NetworkSettings:{Networks:{'zawertun-sftp':{NetworkID:networkId}},Ports:running?{'2222/tcp':[{HostIp:state.wrongBinding?'0.0.0.0':'127.0.0.1',HostPort:String(state.savedPort??22222)}]}:{}}};};
 const container={id:cid,inspect,start:async()=>{events.push('start');if(state.startError)throw new Error('daemon error contains PUBLIC_KEY=do-not-log');running=true;},remove:async()=>{events.push('remove-created');}};
 const docker={getImage:(name:string)=>({inspect:async()=>{assert.equal(name,'zawertun/sftp:local');events.push('image');if(state.lookupError)throw new Error('private daemon detail');return {Id:imageId};}}),getNetwork:(name:string)=>({inspect:async()=>{events.push('network');return {Id:networkId,Name:name,Driver:'bridge',Internal:false,Options:{'com.docker.network.bridge.enable_icc':'false','com.docker.network.bridge.name':state.networkBridge}};}}),getContainer:()=>({remove:async()=>{events.push('remove-old');}}),createVolume:async()=>{events.push('volume');},createContainer:async(input:any)=>{events.push('create');spec=input;return container;}};
 const configurations={begin:async(...args:any[])=>{events.push('begin');claim=args;if(state.claimError)throw state.claimError;return {generation,port:state.savedPort};},complete:async(...args:any[])=>{events.push('complete');assert.deepEqual(args,[id,generation,cid,state.savedPort??22222]);if(state.completeError)throw state.completeError;},uncertain:async(...args:any[])=>{events.push('uncertain');assert.deepEqual(args,[id,generation]);}};
 const run=(start=true,key='ssh-ed25519 AAAA fixture\n')=>provisionNativeSftp({id,user_id:owner},key,{start},{docker:docker as any,configurations:configurations as any,networkName:'zawertun-sftp',logConfig:{Type:'json-file',Config:{'max-size':'5m','max-file':'2'}}});
 return {state,events,run,spec:()=>spec,claim:()=>claim};
}

test('SFTP records independent approved inputs before mutation and applies fresh actual port',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),{port:22222,user:'project',host:'127.0.0.1',path:'/files'});
 assert.deepEqual(f.events,['image','network','begin','remove-old','volume','create','inspect','start','inspect','complete']);
 assert.deepEqual(f.claim(),[id,owner,'ssh-ed25519 AAAA fixture',imageId,'zawertun-sftp',{restore:false,networkId}]);
 assert.deepEqual(f.spec().Env,['PUBLIC_KEY=ssh-ed25519 AAAA fixture']);
 assert.equal(f.spec().HostConfig.PortBindings['2222/tcp'][0].HostIp,'127.0.0.1');
});
test('pending/conflicting configuration claim prevents destructive Docker calls',async()=>{
 const f=fixture();f.state.claimError=Object.assign(new Error('Konfiguracja jest zajęta'),{code:'SFTP_CONFIGURATION_CONFLICT'});
 await assert.rejects(f.run(),{code:'SFTP_CONFIGURATION_CONFLICT'});assert.deepEqual(f.events,['image','network','begin']);
});
test('known runtime failure cleans only own created ID and sanitizes key-bearing upstream errors',async()=>{
 const f=fixture();f.state.startError=true;
 await assert.rejects(f.run(),(error:any)=>error.code==='SFTP_CONFIGURATION_UNCERTAIN'&&!JSON.stringify(error).includes('do-not-log')&&!error.message.includes('PUBLIC_KEY')&&!error.cause);
 assert.deepEqual(f.events.slice(-2),['remove-created','uncertain']);assert.ok(!f.events.includes('complete'));
});
test('ambiguous commit leaves container intact; a known rejected commit can clean its own resource',async()=>{
 for(const code of ['SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN','SFTP_CONFIGURATION_CONFLICT','SFTP_CONFIGURATION_NOT_FOUND','SFTP_CONFIGURATION_PROJECT_STATE','SFTP_CONFIGURATION_INVALID','SFTP_CONFIGURATION_ACCOUNT_BLOCKED']){
  const known=code!=='SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN';
  const f=fixture();f.state.completeError=Object.assign(new Error('driver detail includes key'),{code});
  await assert.rejects(f.run(),{code:'SFTP_CONFIGURATION_UNCERTAIN'});assert.equal(f.events.includes('remove-created'),known);assert.equal(f.events.at(-1),'uncertain');
 }
});
test('image drift is rejected before start; foreign resource identity is never removed',async()=>{
 for(const foreign of [false,true]){
  const f=fixture();f.state.wrongImage=!foreign;f.state.wrongOwner=foreign;
  await assert.rejects(f.run(),{code:'SFTP_CONFIGURATION_UNCERTAIN'});assert.ok(!f.events.includes('start'));assert.equal(f.events.includes('remove-created'),!foreign);
 }
});
test('unexpected externally bound port is never marked applied',async()=>{
 const f=fixture();f.state.wrongBinding=true;await assert.rejects(f.run(),{code:'SFTP_CONFIGURATION_UNCERTAIN'});assert.ok(!f.events.includes('complete'));assert.ok(f.events.includes('remove-created'));
});
test('restore preserves fresh DB port and creates stopped configuration',async()=>{
 const f=fixture();f.state.savedPort=23456;assert.equal((await f.run(false)).port,23456);assert.ok(!f.events.includes('start'));assert.equal(f.claim()[5].restore,true);assert.equal(f.spec().HostConfig.PortBindings['2222/tcp'][0].HostPort,'23456');
});
test('invalid public key fails before lookup or mutation',async()=>{
 const f=fixture();await assert.rejects(f.run(true,'ssh-ed25519 AAAA\nsecond key'),{code:'SFTP_KEY_INVALID'});assert.deepEqual(f.events,[]);
});

test('secure SFTP network without the firewall-bound bridge is refused before reservation',async()=>{
 const f=fixture();f.state.networkBridge='unprotected';await assert.rejects(f.run(),{code:'SFTP_POLICY_UNAVAILABLE'});assert.deepEqual(f.events,['image','network']);
});

test('unavailable approved policy lookup preserves existing SFTP before any database claim',async()=>{
 const f=fixture();f.state.lookupError=true;await assert.rejects(f.run(),(error:any)=>error.code==='SFTP_POLICY_UNAVAILABLE'&&!error.message.includes('private daemon')&&!error.cause);assert.deepEqual(f.events,['image']);
});
