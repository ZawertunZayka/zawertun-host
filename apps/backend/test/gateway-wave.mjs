import {createServer,get} from 'node:http';
import {createConnection} from 'node:net';
import {once} from 'node:events';
import assert from 'node:assert/strict';
const load=p=>import(new URL('../'+p,import.meta.url));
const {managedGateway}=await load('src/managedGateway.ts');
const {managedHttpReader}=await load('src/managedHttp.ts');
const {wave}=await load('../../tests/site-load-wave.mjs');
let active=0,peak=0;
const sites=Array.from({length:300},(_,n)=>({host:'p'+n+'.example.test',runtime:'php'}));
const upstream=createServer((req,res)=>setTimeout(()=>res.end(req.headers.host),10));
upstream.listen(0,'127.0.0.1');await once(upstream,'listening');
const gateway=createServer(managedGateway(managedHttpReader({
 resolve:async host=>({host,owner:host,project:host,epoch:'e',revision:'r',container:'a'.repeat(64),runtime:'php',mode:'docker',status:'running',eligible:true}),
 acquire:async()=>{peak=Math.max(peak,++active);return {confirmFinished:async()=>{active--}}},
 connect:async()=>{const s=createConnection(upstream.address().port,'127.0.0.1');await once(s,'connect');return s}
})));
gateway.listen(0,'127.0.0.1');await once(gateway,'listening');
const request=({host})=>new Promise((resolve,reject)=>{
 const start=performance.now();
 get({host:'127.0.0.1',port:gateway.address().port,headers:{Host:host},signal:AbortSignal.timeout(6000)},async res=>{
  let body='';for await(const chunk of res)body+=chunk;
  if(res.statusCode===503)assert.equal(res.headers['retry-after'],'5');
  resolve({status:res.statusCode,valid:body===host,ms:performance.now()-start})
 }).on('error',reject);
});
for(const n of [10,30,50,100,300,30]){
 const {successful,http503,otherErrors,p50Ms,p95Ms,p99Ms,rps}=await wave(sites,n,request);
 console.log({n,successful,http503,otherErrors,p50Ms,p95Ms,p99Ms,rps,peak,active,rss:process.memoryUsage().rss});
 assert.equal(otherErrors,0);assert.equal(active,0);assert(peak<=32);
}
gateway.close();upstream.close();
