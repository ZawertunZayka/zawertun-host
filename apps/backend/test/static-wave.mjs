// Local transport only. No account DB, public listener or production mounts.
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {createStaticFileTransport,checkRustStaticService} from '../src/staticTransport.ts';
import {serveStaticProjectFile} from '../src/staticDelivery.ts';
import {staticAdmission} from '../src/staticAdmission.ts';
import {soak,wave} from '../../../tests/site-load-wave.mjs';

const mode=process.argv[2]??'rust';
assert.ok(['python','rust'].includes(mode));
const binary=mode==='rust'?process.env.ZAWERTUN_RUST_STATIC_TEST_BIN:'/usr/bin/python3';
assert.ok(binary?.startsWith('/')&&(await stat(binary)).isFile());
const root=await mkdtemp('/tmp/zh-transport-');
const socket=root+'/service.sock';
const projects=Array.from({length:300},(_,i)=>({
 id:randomUUID(),runtime:'static',execution_mode:'static',slug:'test-'+i,status:'running'
}));
let child;
try{
 for(const p of projects){
  await mkdir(root+'/projects/'+p.id,{recursive:true});
  await writeFile(root+'/projects/'+p.id+'/index.html',p.id.padEnd(1024,'x'));
 }
 const args=mode==='rust'?[root+'/projects',socket]:[
  '-B','-c','import sys; sys.path.insert(0,"../../tests"); from bench_storage_baseline import python_server; python_server(*sys.argv[1:])',socket,root
 ];
 child=spawn(binary,args,{env:{
  ZAWERTUN_EXPERIMENTAL_STATIC:'1',ZAWERTUN_STATIC_ALLOW_UNMOUNTED:'1',
  ZAWERTUN_STATIC_KEEP_ALIVE:'1',ZAWERTUN_STATIC_WORKERS:'8',
  ZAWERTUN_STATIC_QUEUE:'256',ZAWERTUN_STATIC_WAIT_MS:'250'
 },stdio:'ignore'});
 await once(child,'spawn');
 for(let i=0;i<100;i++){
  if(await stat(socket).catch(()=>null))break;
  await delay(20);
 }
 if(mode==='rust')await checkRustStaticService({socketPath:socket});
 const transport=createStaticFileTransport(mode,{rustSocket:socket,pythonSocket:socket});
 const admit=staticAdmission(mode);
 const request=async p=>{
  const t=performance.now();
  let status=200,body='';
  const reply={
   code(n){status=n;return this;},
   header(){return this;},
   async send(stream){
    if(stream&&status===200)for await(const chunk of stream)body+=chunk.toString();
   }
  };
  try{await admit(p.id,()=>serveStaticProjectFile(p,p.slug+'.example.test','/','example.test',transport,reply),()=>{status=503;});}
  catch{status='error';}
  return {status,valid:body===p.id.padEnd(1024,'x'),ms:performance.now()-t};
 };
 function report(result){
  console.log(JSON.stringify(result));
  if(!result.total||result.total!==result.successful)process.exitCode=1;
 }
 for(const clients of [10,30,50,100,300])report(await wave(projects,clients,request));
 report(await soak(projects,{durationMs:60000,clients:30},request));
}finally{
 if(child?.pid&&child.exitCode===null&&child.signalCode===null){
  const closed=once(child,'exit');
  child.kill();
  await closed;
 }
 await rm(root,{recursive:true,force:true});
}
