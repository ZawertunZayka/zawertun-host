import {Agent,createServer,get} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {managedGateway} from '../src/managedGateway.ts';
import {openManagedGateway} from '../src/managedGatewaySocket.ts';
import {managedHttpReader} from '../src/managedHttp.ts';
import {wave} from '../../../tests/site-load-wave.mjs';

// This tests HTTP admission and transport only. The client pool can queue
// up to the wave size. Its wait is part of every recorded request latency.
const mode=process.argv[2]??'tcp';
assert.ok(['tcp','unix'].includes(mode));
const sockets=Number(process.argv[3]??64);
assert.ok([32,64,96].includes(sockets));
const reuse=process.argv[4]??'reuse';
assert.ok(['reuse','fresh'].includes(reuse));
let active=0,peak=0,reused=0;
const sites=Array.from({length:300},(_,n)=>({host:'p'+n+'.example.test',runtime:'php'}));
const upstream=createServer((req,res)=>setTimeout(()=>res.end(req.headers.host),10));
upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
const read=managedHttpReader({
 resolve:async host=>({host,owner:host,project:host,epoch:'e',revision:'r',container:'a'.repeat(64),runtime:'php',mode:'docker',status:'running',eligible:true}),
 acquire:async()=>{peak=Math.max(peak,++active);return {confirmFinished:async()=>{active--}}},
 connect:async()=>{const s=createConnection(upstream.address().port,'127.0.0.1');await once(s,'connect');return s}
});
const observed=new WeakSet();
const dir=await mkdtemp('/tmp/zh-wave-');
const agent=new Agent({keepAlive:reuse==='reuse',maxSockets:sockets,maxFreeSockets:sockets});
let gateway,endpoint;
try{
 if(mode==='unix'){
  gateway=await openManagedGateway(dir,read);
  endpoint={socketPath:gateway.socketPath,agent};
 }else{
  gateway=createServer(managedGateway(read));
  gateway.listen(0,'127.0.0.1');await once(gateway,'listening');
  endpoint={host:'127.0.0.1',port:gateway.address().port,...(process.argv[3]?{agent}:{})};
 }
 const request=({host})=>new Promise((resolve,reject)=>{
  const start=performance.now();
  const fail=()=>resolve({status:0,valid:false,ms:performance.now()-start});
  get({...endpoint,headers:{Host:host,...(reuse==='fresh'?{Connection:'close'}:{})},signal:AbortSignal.timeout(6000)},async res=>{
   let body='';
   try{for await(const chunk of res)body+=chunk;}
   catch{return fail();}

   if(res.statusCode===503&&res.headers['retry-after']!=='5')return reject(Error('Missing retry policy'));
   resolve({status:res.statusCode,valid:body===host,ms:performance.now()-start});
  }).on('socket',socket=>{if(observed.has(socket))reused++;else observed.add(socket);}).on('error',fail);
 });
 for(const n of [10,30,50,100,300,30]){
  peak=reused=0;
  const {successful,http503,otherErrors,p50Ms,p95Ms,p99Ms,rps,successfulRps}=await wave(sites,n,request);
  console.log(JSON.stringify({mode,pool:endpoint.agent?sockets:null,reuse,n,successful,http503,otherErrors,
   p50Ms,p95Ms,p99Ms,rps,successfulRps,peak,active,reused,rss:process.memoryUsage().rss}));
  assert.equal(otherErrors,0);assert.equal(active,0);assert(peak<=32);
 }
}finally{
 agent.destroy();
 if(gateway)await gateway.close();
 upstream.close();
 await rm(dir,{recursive:true,force:true});
}
