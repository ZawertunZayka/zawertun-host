import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {checkRustStaticService,createStaticFileTransport,readStaticDeliveryMode} from '../src/staticTransport.js';
import {serveStaticProjectFile} from '../src/staticDelivery.js';

const id='123e4567-e89b-42d3-a456-426614174000';
const project={id,slug:'student-site',runtime:'static',execution_mode:'static',status:'running'};
function reply(){return {status:200,headers:{} as Record<string,string>,body:undefined as unknown,code(n:number){this.status=n;return this;},header(k:string,v:string){this.headers[k.toLowerCase()]=v;return this;},send(body?:unknown){this.body=body;return this;}};}
async function consume(stream:any){let out='';for await(const chunk of stream)out+=chunk.toString();return out;}

test('static mode defaults to Python and only permits an explicit fixed Rust mode',()=>{
 assert.equal(readStaticDeliveryMode({}),'python');assert.equal(readStaticDeliveryMode({STATIC_DELIVERY_BACKEND:'rust'}),'rust');
 for(const value of ['','true','/tmp/evil.sock','RUST'])assert.throws(()=>readStaticDeliveryMode({STATIC_DELIVERY_BACKEND:value}));
});

test('shared account storage cannot select a reader without ready-binding attestation',()=>{
 assert.equal(readStaticDeliveryMode({STORAGE_MODE:'account'}),'python');
 assert.equal(readStaticDeliveryMode({STORAGE_MODE:'account',STATIC_DELIVERY_BACKEND:'python'}),'python');
 assert.throws(()=>readStaticDeliveryMode({STORAGE_MODE:'account',STATIC_DELIVERY_BACKEND:'rust'}),/shared binding attestation/);
 assert.equal(readStaticDeliveryMode({STORAGE_MODE:'project',STATIC_DELIVERY_BACKEND:'rust'}),'rust');
});

test('backend chooses the configured Unix socket and keeps host and project checks',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'zh-static-route-'));
 const pythonSocket=path.join(dir,'python.sock'),rustSocket=path.join(dir,'rust.sock');
 const requests:string[]=[];
 const server=(name:string)=>http.createServer((req,res)=>{requests.push(name+':'+req.method+':'+req.url);res.writeHead(200,{'content-type':'text/plain','content-length':'6'});res.end(req.method==='HEAD'?undefined:name);});
 const python=server('python'),rust=server('rust!!');
 await Promise.all([new Promise<void>(r=>python.listen(pythonSocket,r)),new Promise<void>(r=>rust.listen(rustSocket,r))]);
 t.after(async()=>{await Promise.all([new Promise<void>(r=>python.close(()=>r())),new Promise<void>(r=>rust.close(()=>r()))]);await rm(dir,{recursive:true});});
 for(const [mode,expected] of [['python','python'],['rust','rust!!']] as const){
  const transport=createStaticFileTransport(mode,{pythonSocket,rustSocket});const response=reply();
  await serveStaticProjectFile(project,'student-site.zawertun.com','/file.txt','zawertun.com',transport,response);
  assert.equal(response.status,200);assert.equal(await consume(response.body),expected);
  for(const [row,host] of [[project,'other.zawertun.com'],[{...project,status:'stopped'},'student-site.zawertun.com']] as const){
   const denied=reply();await serveStaticProjectFile(row,host,'/file.txt','zawertun.com',transport,denied);assert.equal(denied.status,404);
  }
  const head=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/file.txt','zawertun.com',transport,head,'HEAD');assert.equal(head.status,200);assert.equal(head.body,undefined);
 }
 assert.deepEqual(requests,[`python:GET:/public/${id}/file.txt`,`python:HEAD:/public/${id}/file.txt`,`rust!!:GET:/public/${id}/file.txt`,`rust!!:HEAD:/public/${id}/file.txt`]);
});

test('a missing selected Rust service fails closed without silently using Python',async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'zh-static-fail-'));t.after(()=>rm(dir,{recursive:true}));
 const transport=createStaticFileTransport('rust',{pythonSocket:path.join(dir,'python.sock'),rustSocket:path.join(dir,'missing.sock'),timeoutMs:100});
 const response=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/file.txt','zawertun.com',transport,response);
 assert.equal(response.status,502);assert.equal(response.body,'Static content unavailable');
 await assert.rejects(transport(id,`/public/${id}x/file`,'GET'));
 await assert.rejects(checkRustStaticService({socketPath:path.join(dir,'missing.sock'),timeoutMs:100}));
});
