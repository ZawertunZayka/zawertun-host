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
