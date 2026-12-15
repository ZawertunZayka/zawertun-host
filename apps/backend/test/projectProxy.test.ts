import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectProxySite} from '../src/projectProxy.js';

const id='123e4567-e89b-42d3-a456-426614174000';
test('enabled Docker project keeps its isolated container route',()=>{
 const block=projectProxySite({id,slug:'student-site',runtime:'php',execution_mode:'docker',status:'running'},'zawertun.com');
 assert.match(block??'',/^http:\/\/student-site\.zawertun\.com \{/);assert.match(block??'',/reverse_proxy zh-p-123e4567-e89b-42d3-a456-426614174000:8080/);assert.doesNotMatch(block??'',/backend:3000/);
});
test('stopping a Docker project preserves its current Caddy route behavior',()=>{
 const block=projectProxySite({id,slug:'student-site',runtime:'static',execution_mode:'docker',status:'stopped'},'zawertun.com');
 assert.match(block??'',/reverse_proxy zh-p-123e4567-e89b-42d3-a456-426614174000:8080/);
});
test('enabled lightweight project rewrites to exact backend static path',()=>{
 const block=projectProxySite({id,slug:'student-site',runtime:'static',execution_mode:'static',status:'running'},'zawertun.com');
 assert.match(block??'',/rewrite \* \/_public\/123e4567-e89b-42d3-a456-426614174000\{uri\}/);assert.match(block??'',/reverse_proxy backend:3000/);assert.doesNotMatch(block??'',/zh-p-/);
});
test('stopped, deleting, invalid or incompatible projects generate no route',()=>{
 for(const project of [
  {id,slug:'student-site',runtime:'static',execution_mode:'static',status:'stopped'},
  {id,slug:'student-site',runtime:'static',execution_mode:'static',status:'deleting'},
  {id,slug:'bad;site',runtime:'static',execution_mode:'static',status:'running'},
  {id,slug:'student-site',runtime:'php',execution_mode:'static',status:'running'},
  {id:'bad-id',slug:'student-site',runtime:'static',execution_mode:'docker',status:'running'}
 ])assert.equal(projectProxySite(project,'zawertun.com'),null);
});

test('HTTP redirects use the configured host and original URI before any rewrite or proxy',()=>{
 for(const [runtime,execution_mode] of [['php','docker'],['php','shared_php'],['static','static'],['static','docker']]){
  const block=projectProxySite({id,slug:'student-site',runtime,execution_mode,status:'running'},'zawertun.com');
  assert.ok(block);
  assert.ok(block.startsWith('http://student-site.zawertun.com {\n @insecure header X-Forwarded-Proto http\n redir @insecure https://student-site.zawertun.com{uri} 308\n'));
  assert.doesNotMatch(block,/\{host\}/);
 }
});

test('infrastructure hosts never route to projects or query tenant data',async()=>{
 const {managedPhpResolver}=await import('../src/projectProxy.js');
 const {slug:label}=await import('../src/security.js');
 let calls=0;
 const sql=async()=>{calls++;return [];};
 const resolve=managedPhpResolver(sql as unknown as Parameters<typeof managedPhpResolver>[0],'example.test');
 for(const slug of ['www','db','admin','api','dashboard','mail','host','sftp','pgadmin']){
  assert.equal(label.safeParse(slug).success,false);
  assert.equal(projectProxySite({id,slug,runtime:'php',execution_mode:'docker',status:'running'},'example.test'),null);
  assert.equal(await resolve(slug+'.example.test'),null);
 }
 assert.equal(calls,0);
 await resolve('student.example.test');
 assert.equal(calls,1);
});

test('managed edge pins the school host, omits direct upstreams and rejects unmanaged routes',async()=>{
 const {managedPhpSite}=await import('../src/projectProxy.js');
 const row={id,slug:'student-site',runtime:'php',execution_mode:'docker',status:'running'};
 for(const change of [{slug:'www'},{id:'invalid'},{runtime:'static'},{execution_mode:'shared_php'},{status:'stopped'},{status:'deleting'}]){
  assert.equal(managedPhpSite({...row,...change},'example.test'),null);
 }
 for(const domain of ['Example.test','test\n{}','example.test:80',''])assert.equal(managedPhpSite(row,domain),null);
 const route=managedPhpSite(row,'example.test')!;
 assert.match(route,/reverse_proxy unix\/\/run\/zh-gateway\/gateway.sock/);
 assert.match(route,/header_up Host student-site\.example\.test/);
 assert.match(route,/header Retry-After 5/);
 assert.doesNotMatch(route,/zh-p-|backend:|control\.sock|http\.sock/);
});
