import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import Docker from 'dockerode';
import {RuntimeBroker,runtimeLimits} from '../../runtime/server.mjs';
import {ensureProxyNetworks} from '../src/proxyNetworks.js';

const key=()=>randomBytes(32).toString('hex');

// Exercise Dockerode over the actual broker socket. Only the daemon is replaced.
async function fixture(t:TestContext,count=1){
 const folder=await mkdtemp(join(tmpdir(),'proxy-test-'));
 const socketPath=join(folder,'runtime.sock');
 const broker=new RuntimeBroker({socketPath:join(folder,'no-daemon.sock'),limits:runtimeLimits({})});
 const calls:string[]=[];
 const peers=['zh-caddy','zh-mariadb'].map(name=>({
  Id:key(),Name:'/'+name,Config:{},State:{Running:true},NetworkSettings:{Networks:{} as Record<string,any>}
 }));
 const ids=Array.from({length:count},()=>randomUUID());
 const networks=ids.map(id=>({
  Id:key(),Name:'zh-net-'+id,Internal:true,Driver:'bridge',Labels:{'zawertun.project':id},
  Options:{'com.docker.network.bridge.name':'zh'+id.replaceAll('-','').slice(0,10)},
  Containers:{} as Record<string,any>
 }));
 function attach(network=networks[0],peer=peers[0]){
  const EndpointID=key();
  network.Containers[peer.Id]={Name:peer.Name.slice(1),EndpointID};
  peer.NetworkSettings.Networks[network.Name]={NetworkID:network.Id,EndpointID,Aliases:peer===peers[1]?['database']:[]};
 }
 for(const network of networks)for(const peer of peers)attach(network,peer);
 const state={conflict:false,repair:true};
 broker.daemonJson=async(method:string,path:string,body:any)=>{
  calls.push(method+' '+path);
  const [,kind,ref,operation]=path.split('/');
  const network=networks.find(n=>n.Name===ref||n.Id===ref);
  const peer=peers.find(p=>p.Name==='/'+ref||p.Id===ref);
  if(method==='GET'&&kind==='containers'&&operation==='json'&&peer)return {body:peer,statusCode:200};
  if(method==='GET'&&kind==='networks'&&!operation&&network)return {body:network,statusCode:200};
  if(method==='POST'&&operation==='connect'&&network){
   const target=peers.find(p=>p.Id===body.Container);
   assert.ok(target);
   assert.equal(network.Id,ref);
   assert.deepEqual(body.EndpointConfig.Aliases,target===peers[1]?['database']:[]);
   if(state.repair)attach(network,target);
   if(state.conflict)throw Object.assign(new Error('Network endpoint already exists'),{statusCode:403});
   return {body:{},statusCode:200};
  }
  throw Object.assign(new Error('Unexpected request'),{statusCode:404});
 };
 const server=broker.server();
 await new Promise<void>((resolve,reject)=>server.once('error',reject).listen(socketPath,resolve));
 t.after(async()=>{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(resolve));
  await rm(folder,{recursive:true});
 });
 function disconnect(index:number){
  delete networks[0].Containers[peers[index].Id];
  delete peers[index].NetworkSettings.Networks[networks[0].Name];
 }
 return {reload:()=>ensureProxyNetworks(new Docker({socketPath}),ids),networks,peers,calls,disconnect,state};
}

test('100 healthy Docker projects require two peer reads, one inspection per network and no mutations',async t=>{
 const f=await fixture(t,100);
 assert.equal((await f.reload()).Id,f.peers[0].Id);
 assert.equal(f.calls.length,102);
 assert.ok(f.calls.every(call=>call.startsWith('GET ')));
});

test('static-only proxy configuration needs no project network or database peer',async t=>{
 const f=await fixture(t,0);
 await f.reload();
 assert.deepEqual(f.calls,['GET /containers/zh-caddy/json']);
});

test('disconnected peers are repaired once and conflicting connects need fresh endpoint evidence',async t=>{
 const f=await fixture(t);
 f.disconnect(1);
 await f.reload();
 f.disconnect(0);
 f.state.conflict=true;
 await f.reload();
 await f.reload();
 assert.equal(f.calls.filter(call=>call.startsWith('POST ')).length,2);
 f.disconnect(1);
 f.state.repair=false;
 await assert.rejects(f.reload(),/PROJECT_NETWORK_DRIFT/);
});

test('mismatched bridge, peer, alias or endpoint prevents publication without unwanted writes',async t=>{
 const f=await fixture(t);
 const net=f.networks[0],db=f.peers[1];
 const endpoint=db.NetworkSettings.Networks[net.Name];
 endpoint.NetworkID=key();
 await assert.rejects(f.reload(),/PROJECT_NETWORK_DRIFT/);
 endpoint.NetworkID=net.Id;
 endpoint.Aliases=[];
 await assert.rejects(f.reload(),/PROJECT_NETWORK_DRIFT/);
 endpoint.Aliases=['database'];
 const peer=net.Containers[db.Id];
 peer.Name='other';
 await assert.rejects(f.reload(),/PROJECT_NETWORK_DRIFT/);
 peer.Name='zh-mariadb';
 peer.EndpointID=key();
 await assert.rejects(f.reload(),/PROJECT_NETWORK_DRIFT/);
 net.Driver='overlay';
 await assert.rejects(f.reload(),{statusCode:403});
 assert.ok(f.calls.every(call=>call.startsWith('GET ')));
});
