import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer,type RequestListener} from 'node:http';
import {createConnection} from 'node:net';
import {managedHttpReader} from '../src/managedHttp.js';

const route={project:'p',owner:'o',epoch:'e',revision:'0',host:'a.example.test',container:'a'.repeat(64),
 runtime:'php',mode:'docker',eligible:true,status:'running'};
const req={method:'GET',path:'/path?q=1',host:route.host,signal:new AbortController().signal};

async function fixture(handler:RequestListener){
 const server=createServer(handler);
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const addr=server.address();
 assert.ok(addr&&typeof addr!=='string');
 let current={...route},acquired=0,finished=0,connections=0;
 const read=managedHttpReader({
  resolve:async()=>current,
  acquire:async target=>{
   assert.deepEqual(target,{project:'p',owner:'o',kind:'http'});
   acquired++;
   return {async confirmFinished(){finished++;}};
  },
  connect:async()=>{
   connections++;
   const socket=createConnection(addr.port,'127.0.0.1');
   await once(socket,'connect');
   return socket;
  },
 });
 return {read,stats:()=>[acquired,connections,finished],set:(r:typeof route)=>{current=r;},
  close(){server.closeAllConnections();server.close();}};
}

test('managed HTTP keeps the lease through streamed GET and empty HEAD',async t=>{
 const f=await fixture((request,res)=>{
  assert.equal(request.headers.host,route.host);
  assert.equal(request.url,req.path);
  assert.equal(request.headers.authorization,undefined);
  assert.equal(request.headers.cookie,undefined);
  res.write('abc');res.end('def');
 });
 t.after(f.close);
 let body='';
 assert.equal(await f.read(req,async(_,chunk)=>{
  assert.deepEqual(f.stats(),[1,1,0]);
  body+=chunk;
 }),200);
 assert.equal(body,'abcdef');
 assert.equal(await f.read({...req,method:'HEAD'},async()=>assert.fail()),200);
 assert.deepEqual(f.stats(),[2,2,2]);
});

test('wrong host, invalid target and unavailable projects cannot wake PHP',async t=>{
 const f=await fixture(()=>assert.fail());
 t.after(f.close);
 for(const change of [{host:'b.example.test'},{method:'POST'},{path:'//evil.test/'},{path:'/a\r\n'}]){
  await assert.rejects(f.read({...req,...change},async()=>{}));
 }
 for(const change of [{eligible:false},{status:'stopped'},{runtime:'static'},{mode:'shared_php'}]){
  f.set({...route,...change});
  await assert.rejects(f.read(req,async()=>{}));
 }
 assert.deepEqual(f.stats(),[0,0,0]);
});

test('post-wake permission changes release unused leases without dispatch',async()=>{
 for(const change of [{project:'other'},{owner:'other'},{epoch:'new'},{revision:'2'},{eligible:false},{status:'stopped'},
  {container:'b'.repeat(64)},{host:'b.example.test'}]){
  let current={...route},finished=0,connections=0;
  const read=managedHttpReader({
   resolve:async()=>current,
   acquire:async()=>{Object.assign(current,change);return {async confirmFinished(){finished++;}};},
   connect:async()=>{connections++;throw Error();},
  });
  await assert.rejects(read(req,async()=>{}),/PHP_ROUTE_UNAVAILABLE/);
  assert.deepEqual([finished,connections],[1,0]);
 }
});

test('downstream disconnect still drains the upstream before completion',async t=>{
 let finish!:()=>void;
 const f=await fixture((_,res)=>{finish=()=>res.end('last');res.write('first');});
 t.after(f.close);
 const abort=new AbortController();
 let calls=0;
 await assert.rejects(f.read({...req,signal:abort.signal},async()=>{
  calls++;abort.abort();assert.deepEqual(f.stats(),[1,1,0]);finish();
 }),{name:'AbortError'});
 assert.equal(calls,1);
 assert.deepEqual(f.stats(),[1,1,1]);
});

test('truncated upstream is never replayed or reported complete',async t=>{
 const f=await fixture((_,res)=>{
  res.writeHead(200,{'Content-Length':10});
  res.write('abc',()=>res.destroy());
 });
 t.after(f.close);
 await assert.rejects(f.read(req,async()=>{}));
 assert.deepEqual(f.stats(),[1,1,0]);
});

test('a disconnect interrupts a blocked downstream write without retaining the slot',{timeout:3000},async t=>{
 const f=await fixture((_,res)=>res.end('content'));
 t.after(f.close);
 const abort=new AbortController();
 await assert.rejects(f.read({...req,signal:abort.signal},async()=>{
  abort.abort();
  await new Promise<void>(()=>{});
 }),{name:'AbortError'});
 assert.deepEqual(f.stats(),[1,1,1]);
});

test('32 readers bound concurrent work before any further lookup',async()=>{
 let release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 let lookups=0;
 const read=managedHttpReader({
  resolve:async()=>{lookups++;await wait;return null;},
  acquire:async()=>assert.fail(),
  connect:async()=>assert.fail(),
 });
 const queued=Array.from({length:32},()=>assert.rejects(read(req,async()=>{}),/PHP_ROUTE_UNAVAILABLE/));
 await assert.rejects(read(req,async()=>{}),/PHP_ROUTE_UNAVAILABLE/);
 assert.equal(lookups,32);
 release();
 await Promise.all(queued);
 await assert.rejects(read(req,async()=>{}),/PHP_ROUTE_UNAVAILABLE/);
 assert.equal(lookups,33);
});

test('route revision changing during connection prevents any HTTP bytes',async t=>{
 const server=createServer(()=>assert.fail('stale request reached PHP'));
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const addr=server.address();
 assert.ok(addr&&typeof addr!=='string');
 let revision='1',finished=0;
 const read=managedHttpReader({
  resolve:async()=>({...route,revision}),
  acquire:async()=>({async confirmFinished(){finished++;}}),
  connect:async()=>{
   const socket=createConnection(addr.port,'127.0.0.1');
   await once(socket,'connect');
   revision='2';
   return socket;
  },
 });
 await assert.rejects(read(req,async()=>{}),/PHP_ROUTE_UNAVAILABLE/);
 assert.equal(finished,1);
});

test('owner admission spans multiple hosts and releases on failed wake',async()=>{
 let release!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const acquired:string[]=[];
 const read=managedHttpReader({
  resolve:async host=>({...route,host,project:host,owner:host==='other.example.test'?'other':'same'}),
  acquire:async({owner})=>{acquired.push(owner);await wait;throw Error('wake failed');},
  connect:async()=>assert.fail(),
 });
 const attempt=(host:string)=>read({...req,host},async()=>{});
 const blocked=Array.from({length:8},(_,i)=>assert.rejects(attempt('p'+i+'.example.test'),/wake failed/));
 await assert.rejects(attempt('alias.example.test'),{name:'Error',message:'PHP_ROUTE_UNAVAILABLE'});
 const other=assert.rejects(attempt('other.example.test'),/wake failed/);
 release();
 await Promise.all([...blocked,other]);
 assert.deepEqual(acquired,[...Array(8).fill('same'),'other']);
 await assert.rejects(attempt('alias.example.test'),/wake failed/);
 assert.equal(acquired.length,10);
});

test('forms pin the route before upload and refuse reassignment before lease acquisition',async()=>{
 for(const change of [{owner:'new'},{project:'other'},{epoch:'new'},{revision:'2'},{status:'stopped'}]){
  let current={...route},lookups=0,uploads=0;
  const read=managedHttpReader({
   resolve:async()=>{lookups++;return current;},
   acquire:async()=>assert.fail('stale upload must not wake PHP'),
   connect:async()=>assert.fail(),
  });
  const form=async()=>{
   assert.equal(lookups,1);
   uploads++;
   current={...route,...change};
   return Buffer.from('name=school');
  };
  await assert.rejects(read({...req,method:'POST',form},async()=>{}),/PHP_ROUTE_UNAVAILABLE/);
  assert.deepEqual([lookups,uploads],[2,1]);
 }
});
