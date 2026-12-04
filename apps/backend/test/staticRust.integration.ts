import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,symlink,rm,stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {checkRustStaticService,createStaticFileTransport} from '../src/staticTransport.js';
import {serveStaticProjectFile} from '../src/staticDelivery.js';

const binary=process.env.ZAWERTUN_RUST_STATIC_TEST_BIN;
const id='123e4567-e89b-42d3-a456-426614174000';
const project={id,slug:'student-site',runtime:'static',execution_mode:'static',status:'running'};
function reply(){return {status:200,headers:{} as Record<string,string>,body:undefined as unknown,code(n:number){this.status=n;return this;},header(k:string,v:string){this.headers[k.toLowerCase()]=v;return this;},send(body?:unknown){this.body=body;return this;}};}
async function consume(stream:any){let out='';for await(const chunk of stream)out+=chunk.toString();return out;}

test('backend reads the actual Rust service through a private socket with host and path checks',{skip:!binary},async t=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'zh-rust-static-integration-'));
 const projects=path.join(dir,'projects'),root=path.join(projects,id),socket=path.join(dir,'static.sock');
 await mkdir(root,{recursive:true});await writeFile(path.join(root,'index.html'),'project safe content');
 await writeFile(path.join(dir,'secret'),'private');await symlink(path.join(dir,'secret'),path.join(root,'escape'));
 const child=spawn(binary!,[projects,socket],{env:{...process.env,ZAWERTUN_EXPERIMENTAL_STATIC:'1',ZAWERTUN_STATIC_ALLOW_UNMOUNTED:'1'},stdio:'ignore'});
 t.after(async()=>{child.kill('SIGTERM');if(child.exitCode===null)await new Promise<void>(r=>child.once('exit',()=>r()));await rm(dir,{recursive:true});});
 let ready=false;for(let i=0;i<100;i++){if(await stat(socket).then(s=>s.isSocket()).catch(()=>false)){ready=true;break;}if(child.exitCode!==null)break;await delay(20);}
 assert.ok(ready,'Rust service must open its private socket');assert.equal((await stat(socket)).mode&0o777,0o600);
 await checkRustStaticService({socketPath:socket});
 const transport=createStaticFileTransport('rust',{rustSocket:socket});
 const good=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/','zawertun.com',transport,good);
 assert.equal(good.status,200);assert.equal(await consume(good.body),'project safe content');
 const etag=good.headers.etag;assert.match(etag,/^W\//);assert.ok(good.headers['last-modified']);
 const notModified=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/','zawertun.com',transport,notModified,'GET',{'if-none-match':etag});
 assert.equal(notModified.status,304);assert.equal(notModified.body,undefined);
 const partial=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/','zawertun.com',transport,partial,'GET',{range:'bytes=0-6'});
 assert.equal(partial.status,206);assert.equal(await consume(partial.body),'project');assert.equal(partial.headers['content-range'],'bytes 0-6/20');
 const unsatisfied=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/','zawertun.com',transport,unsatisfied,'GET',{range:'bytes=200-300'});
 assert.equal(unsatisfied.status,416);assert.equal(unsatisfied.headers['content-range'],'bytes */20');
 const staleIfRange=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/','zawertun.com',transport,staleIfRange,'GET',{range:'bytes=0-6','if-range':etag});
 assert.equal(staleIfRange.status,200);assert.equal(await consume(staleIfRange.body),'project safe content');
 const conditionalStopped=reply();await serveStaticProjectFile({...project,status:'stopped'},'student-site.zawertun.com','/','zawertun.com',transport,conditionalStopped,'GET',{'if-none-match':'*'});
 assert.equal(conditionalStopped.status,404);
 const blockedOwner=reply();await serveStaticProjectFile({...project,ownerBlocked:true},'student-site.zawertun.com','/','zawertun.com',transport,blockedOwner,'GET',{'if-none-match':etag});assert.equal(blockedOwner.status,404);

 const badHost=reply();await serveStaticProjectFile(project,'other.zawertun.com','/','zawertun.com',transport,badHost);assert.equal(badHost.status,404);
 const stopped=reply();await serveStaticProjectFile({...project,status:'stopped'},'student-site.zawertun.com','/','zawertun.com',transport,stopped);assert.equal(stopped.status,404);
 const escape=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/escape','zawertun.com',transport,escape);assert.equal(escape.status,404);
 const traversal=reply();await serveStaticProjectFile(project,'student-site.zawertun.com','/%2e%2e/secret','zawertun.com',transport,traversal);assert.equal(traversal.status,404);
});
