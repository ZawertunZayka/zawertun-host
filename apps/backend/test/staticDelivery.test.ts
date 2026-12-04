import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {normalizeRequestHost,serveStaticProjectFile,staticStorageRequestPath} from '../src/staticDelivery.js';

const site={id:'123e4567-e89b-42d3-a456-426614174000',slug:'student-site',runtime:'static',execution_mode:'static',status:'running'};
function response(){return {status:200,headers:{} as Record<string,string>,body:undefined as unknown,code(n:number){this.status=n;return this;},header(k:string,v:string){this.headers[k.toLowerCase()]=v;return this;},send(body?:unknown){this.body=body;return this;}};}

test('normalizes only valid DNS hostnames and rejects ports or authority tricks',()=>{
 assert.equal(normalizeRequestHost('STUDENT-SITE.ZAWERTUN.COM'),'student-site.zawertun.com');
 assert.equal(normalizeRequestHost('student-site.zawertun.com.'),'student-site.zawertun.com');
 for(const host of ['', ' student-site.zawertun.com','student-site.zawertun.com:443','student-site.zawertun.com,evil.test','a..b'])assert.equal(normalizeRequestHost(host),null);
});

test('serves only an enabled static no-container project on its exact Host',async()=>{
 const reply=response();let requested='';
 await serveStaticProjectFile(site,'STUDENT-SITE.ZAWERTUN.COM','/assets/app.js','zawertun.com',async(id,path)=>{requested=`${id}:${path}`;return {statusCode:200,headers:{'content-type':'application/javascript','content-length':'8'},body:Readable.from(['console!'])};},reply);
 assert.equal(reply.status,200);assert.equal(reply.headers['content-type'],'application/javascript');assert.equal(reply.headers['content-length'],'8');assert.equal(reply.headers['x-content-type-options'],'nosniff');assert.equal(requested,`${site.id}:/public/${site.id}/assets/app.js`);assert.ok(reply.body instanceof Readable);
});

test('wrong Host, status, runtime or mode fails closed without reading storage',async()=>{
 let calls=0;
 for(const [project,host] of [[site,'other.zawertun.com'],[{...site,status:'stopped'},'student-site.zawertun.com'],[{...site,execution_mode:'docker'},'student-site.zawertun.com'],[{...site,runtime:'php'},'student-site.zawertun.com'],[{...site,ownerBlocked:true},'student-site.zawertun.com'],[null,'student-site.zawertun.com']] as const){
  const reply=response();await serveStaticProjectFile(project,host,'/index.html','zawertun.com',async()=>{calls++;throw new Error('must not read');},reply);assert.equal(reply.status,404);
 }
 assert.equal(calls,0);
});

test('storage failures become a generic gateway response without leaking details',async()=>{
 const reply=response();await serveStaticProjectFile(site,'student-site.zawertun.com','/index.html','zawertun.com',async()=>{throw new Error('/opt/private/project secret');},reply);
 assert.equal(reply.status,502);assert.equal(reply.body,'Static content unavailable');assert.doesNotMatch(String(reply.body),/private|secret/);
});

test('storage socket path keeps encoded URL bytes for one safe decode in storage',()=>{
 assert.equal(staticStorageRequestPath(site.id,'/assets/%2e%2e/image.png'),`/public/${site.id}/assets/%2e%2e/image.png`);
 assert.equal(staticStorageRequestPath(site.id,''),`/public/${site.id}/`);
 assert.throws(()=>staticStorageRequestPath('../other','/index.html'));
});

test('HEAD forwards only headers and closes the storage response stream',async()=>{
 const reply=response();const body=Readable.from(['must not be sent']);
 await serveStaticProjectFile(site,'student-site.zawertun.com','/index.html','zawertun.com',async()=>({statusCode:200,headers:{'content-type':'text/html','content-length':'16'},body}),reply,'HEAD');
 assert.equal(reply.status,200);assert.equal(reply.body,undefined);assert.equal(body.destroyed,true);
});

test('conditional and Range headers are bounded and only public representation headers pass through',async()=>{
 const reply=response(),body=Readable.from(['bc']);let sent:unknown;
 await serveStaticProjectFile(site,'student-site.zawertun.com','/file','zawertun.com',async(_id,_path,_method,headers)=>{
  sent=headers;return {statusCode:206,headers:{'content-range':'bytes 1-2/4','content-length':'2',etag:'W/"fixture"','accept-ranges':'bytes','set-cookie':'fixture=must-not-pass','cache-control':'public,max-age=999'},body};
 },reply,'GET',{range:'bytes=1-2','if-none-match':'W/"other"',cookie:'fixture-session',authorization:'fixture-token',host:'other.test'});
 assert.deepEqual(sent,{range:'bytes=1-2','if-none-match':'W/"other"'});
 assert.equal(reply.status,206);assert.equal(reply.headers['content-range'],'bytes 1-2/4');
 assert.equal(reply.headers.etag,'W/"fixture"');assert.equal(reply.headers['cache-control'],'no-cache');assert.equal(reply.headers['set-cookie'],undefined);
 for(const headers of [{range:'a'.repeat(1025)},{range:['bytes=1-2','bytes=3-4']},{'if-none-match':'bad\r\nvalue'}]){
  const denied=response();let calls=0;
  await serveStaticProjectFile(site,'student-site.zawertun.com','/file','zawertun.com',async()=>{calls++;throw new Error('must not read')},denied,'GET',headers);
  assert.equal(denied.status,400);assert.equal(calls,0);
 }
});

test('304 and 416 close upstream bodies while overload keeps 503 and Retry-After',async()=>{
 for(const statusCode of [304,416,503]){
  const body=Readable.from(['must not pass']),reply=response();
  await serveStaticProjectFile(site,'student-site.zawertun.com','/file','zawertun.com',async()=>({statusCode,headers:{etag:'W/"fixture"','content-range':'bytes */4'},body}),reply,'GET',{range:'bytes=10-20'});
  assert.equal(reply.status,statusCode);assert.equal(body.destroyed,true);
  if(statusCode===503){assert.equal(reply.headers['retry-after'],'1');assert.equal(reply.headers['cache-control'],'no-store');}
  else assert.equal(reply.body,undefined);
 }
});
