import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chmod,mkdtemp,rm,symlink} from 'node:fs/promises';
import {createServer,type RequestListener} from 'node:http';
import {once} from 'node:events';
import {runtimeActivityClient} from '../src/runtimeActivity.js';

const target={owner:randomUUID(),project:randomUUID(),kind:'terminal' as const};
const token=randomUUID();
const base=`/v1/projects/${target.project}/owners/${target.owner}/activity`;
const body=(state:string)=>JSON.stringify({token,state,kind:target.kind});
async function fixture(handler:RequestListener,run:(path:string)=>Promise<void>){
 const directory=await mkdtemp('/tmp/zh-activity-');
 const path=directory+'/control.sock';
 const server=createServer(handler);
 try{
  server.listen(path);
  await once(server,'listening');
  await chmod(path,0o600);
  await run(path);
 }finally{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  await rm(directory,{force:true,recursive:true});
 }
}

test('lost start acknowledgement recovers by status and completes only on confirmation',async()=>{
 const requests:string[]=[];
 await fixture((req,res)=>{
  requests.push(req.method+' '+req.url);
  switch(requests.length){
   case 1:return res.writeHead(201).end(body('reserved'));
   case 2:return res.destroy();
   case 3:return res.writeHead(200).end(body('active'));
   default:return res.writeHead(204).end();
  }
 },async path=>{
  const handle=await runtimeActivityClient(path)(target);
  assert.deepEqual(requests,['POST '+base+'/reserve','POST '+base+'/'+token+'/start','GET '+base+'/'+token]);
  assert.ok(!JSON.stringify(handle).includes(token));
  await Promise.all([handle.confirmFinished(),handle.confirmFinished()]);
  assert.equal(requests.length,4);
  assert.equal(requests[3],'POST '+base+'/'+token+'/complete');
 });
});

test('wrong identity, failed and rejected starts never expose a usable handle',async()=>{
 for(const state of ['wrong','failed','rejected']){
  const requests:string[]=[];
  await fixture((req,res)=>{
   requests.push(req.url!);
   if(requests.length===1)return res.writeHead(201).end(body('reserved'));
   if(requests.length===2)return res.writeHead(202).end(state==='wrong'?body('active').replace(token,randomUUID()):body(state));
   res.writeHead(204).end();
  },async path=>{
   await assert.rejects(runtimeActivityClient(path)(target),/RUNTIME_ACTIVITY_/);
   assert.equal(requests.length,state==='rejected'?3:2);
   if(state==='rejected')assert.equal(requests[2],base+'/'+token+'/complete');
  });
 }
});

test('unsafe socket paths, permissions and malformed owner IDs are refused locally',async()=>{
 let contacts=0;
 await fixture((_,res)=>{contacts++;res.writeHead(500).end();},async path=>{
  await symlink(path,path+'.link');
  await assert.rejects(runtimeActivityClient(path+'.link')(target),/UNAVAILABLE/);
  await assert.rejects(runtimeActivityClient(path)({...target,owner:'../foo'}),/UNAVAILABLE/);
  await chmod(path,0o666);
  await assert.rejects(runtimeActivityClient(path)(target),/UNAVAILABLE/);
  assert.equal(contacts,0);
 });
});

test('missing terminal listener cancels an unclaimed lease once and never retries a claimed one',async()=>{
 for(const status of [204,409]){
  const requests:string[]=[];
  await fixture((req,res)=>{
   requests.push(req.url!);
   if(requests.length===1)return res.writeHead(201).end(body('reserved'));
   if(requests.length===2)return res.writeHead(202).end(body('active'));
   res.writeHead(status).end();
  },async path=>{
   const handle=await runtimeActivityClient(path)(target);
   await assert.rejects(handle.attachTerminal(new AbortController().signal),/UNCONFIRMED/);
   await assert.rejects(handle.attachTerminal(new AbortController().signal),/UNAVAILABLE/);
   await assert.rejects(handle.confirmFinished(),/UNAVAILABLE/);
   assert.deepEqual(requests,[base+'/reserve',base+'/'+token+'/start',base+'/'+token+'/complete']);
  });
 }
});

test('private HTTP transport binds the lease and SQL container before request bytes',async()=>{
 const {createServer:netServer}=await import('node:net');
 const {managedHttpReader}=await import('../src/managedHttp.js');
 const {dirname}=await import('node:path');
 const container='a'.repeat(64),host='php.example.test';
 let releases=0,connections=0;
 await fixture((req,res)=>{
  if(req.url===base+'/'+token+'/complete'){releases++;res.writeHead(204).end();return;}
  const reserve=req.url===base+'/reserve';
  res.writeHead(reserve?201:202).end(JSON.stringify({token,kind:'http',state:reserve?'reserved':'active'}));
 },async path=>{
  const sock=dirname(path)+'/http.sock';
  const bridge=netServer(peer=>{
   connections++;
   let bytes=Buffer.alloc(0),accepted=false;
   peer.on('data',chunk=>{
    bytes=Buffer.concat([bytes,chunk]);
    if(!accepted){
     if(bytes.length<112)return;
     const expected=Buffer.concat([Buffer.from([target.project,target.owner,token].join('').replaceAll('-',''),'hex'),Buffer.from(container,'ascii')]);
     assert.ok(bytes.equals(expected));
     bytes=Buffer.alloc(0);
     accepted=true;
     peer.write(Buffer.from([1]));
    }else if(bytes.includes('\r\n\r\n')){
     assert.match(bytes.toString(),/^GET \/index.php HTTP\/1.1\r\n/);
     peer.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nOK');
    }
   });
  });
  bridge.listen(sock);
  await once(bridge,'listening');
  await chmod(sock,0o600);
  try{
   const read=managedHttpReader({
    resolve:async()=>({...target,container,host,runtime:'php',mode:'docker',eligible:true,status:'running',epoch:'e',revision:'1'}),
    acquire:runtimeActivityClient(path),
    connect:async()=>assert.fail('must use lease-bound socket'),
   });
   let response='';
   const status=await read({host,path:'/index.php',method:'GET',signal:AbortSignal.timeout(3000)},async(_,data)=>{response+=data;});
   assert.deepEqual([response,status,releases,connections],['OK',200,1,1]);
  }finally{bridge.close();}
 });
});
