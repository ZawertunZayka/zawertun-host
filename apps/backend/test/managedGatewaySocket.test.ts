import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {chmod,lstat,mkdtemp,readFile,rm,symlink,writeFile} from 'node:fs/promises';
import {get} from 'node:http';
import {once} from 'node:events';
import {openManagedGateway} from '../src/managedGatewaySocket.js';

async function fixture(t:TestContext){
 const dir=await mkdtemp('/tmp/zh-gateway-');
 t.after(()=>rm(dir,{recursive:true,force:true}));
 return dir;
}

test('private listener rejects public or aliased directories and preserves an existing endpoint',async t=>{
 const dir=await fixture(t);
 const deny=async()=>assert.fail();
 await chmod(dir,0o755);
 await assert.rejects(openManagedGateway(dir,deny),/PHP_GATEWAY_DIRECTORY/);
 await chmod(dir,0o700);
 await symlink(dir,dir+'/alias');
 await assert.rejects(openManagedGateway(dir+'/alias',deny),/PHP_GATEWAY_DIRECTORY/);
 await writeFile(dir+'/gateway.sock','preserve');
 await assert.rejects(openManagedGateway(dir,deny),{code:'EADDRINUSE'});
 assert.equal(await readFile(dir+'/gateway.sock','utf8'),'preserve');
});

test('shutdown waits for detached work and removes the private socket',{timeout:5000},async t=>{
 const dir=await fixture(t);
 let release!:()=>void,started!:()=>void,disconnected!:()=>void;
 const wait=new Promise<void>(r=>{release=r;});
 const ready=new Promise<void>(r=>{started=r;});
 const aborted=new Promise<void>(r=>{disconnected=r;});
 const gateway=await openManagedGateway(dir,async({signal})=>{
  signal.addEventListener('abort',disconnected,{once:true});
  started();
  await wait;
  throw Error('aborted');
 });
 t.after(async()=>{release();await gateway.close();});
 const {socketPath}=gateway;
 assert.equal((await lstat(socketPath)).mode&0o777,0o600);
 const req=get({socketPath,headers:{Host:'a.example.test'},agent:false});
 req.on('error',()=>{});
 await ready;
 const closed=once(req,'close').catch(()=>{});
 req.destroy();
 await closed;
 await aborted;
 const done=gateway.close();
 assert.equal(gateway.close(),done);
 let finished=false;
 void done.then(()=>{finished=true;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(finished,false);
 release();
 await done;
 await assert.rejects(lstat(socketPath),{code:'ENOENT'});
});

test('startup timeout answers early, then shutdown waits for a late unused lease',{timeout:5000},async t=>{
 const {managedHttpReader}=await import('../src/managedHttp.js');
 t.mock.timers.enable({apis:['setTimeout']});
 const dir=await fixture(t);
 let release!:()=>void,started!:()=>void;
 const wait=new Promise<void>(r=>{release=r;});
 const ready=new Promise<void>(r=>{started=r;});
 let finished=0,connections=0;
 const gateway=await openManagedGateway(dir,managedHttpReader({
  resolve:async host=>({host,owner:'owner',project:'project',container:'a'.repeat(64),epoch:'e',revision:'1',
   runtime:'php',mode:'docker',status:'running',eligible:true}),
  acquire:async()=>{started();await wait;return {async confirmFinished(){finished++;}};},
  connect:async()=>{connections++;throw Error('expired');},
 }));
 t.after(async()=>{release();await gateway.close();});
 const request=get({socketPath:gateway.socketPath,headers:{Host:'a.example.test'},agent:false});
 const response=once(request,'response');
 await ready;
 t.mock.timers.tick(12000);
 const [res]=await response;
 let text='';
 for await(const chunk of res)text+=chunk;
 assert.equal(res.statusCode,503);
 assert.equal(res.headers['retry-after'],'5');
 assert.equal(res.headers['cache-control'],'private, no-store');
 assert.match(text,/Uruchomienie projektu trwa zbyt długo/);
 let closed=false;
 const closing=gateway.close().then(()=>{closed=true;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual([closed,finished,connections],[false,0,0]);
 release();
 await closing;
 assert.deepEqual([closed,finished,connections],[true,1,0]);
});
