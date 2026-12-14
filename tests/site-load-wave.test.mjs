import test from 'node:test';
import assert from 'node:assert/strict';
import {probe,summarize,wave,workload} from './site-load-wave.mjs';

test('legacy PHP workload remains available, mixed profile bounds active PHP independently',()=>{
 const legacy=workload();
 assert.equal(legacy.projects.filter(p=>p.active&&p.runtime==='php').length,300);
 assert.deepEqual(legacy.clients,[300]);
 for(const active of [1,10,30,100]){
  const {projects,clients}=workload('mixed',String(active));
  assert.deepEqual(clients,[10,30,50,100,300]);
  assert.equal(projects.length,300);
  assert.equal(projects.filter(p=>p.runtime==='static'&&p.execution_mode==='static'&&p.active).length,200);
  assert.equal(projects.filter(p=>p.runtime==='php'&&p.execution_mode==='docker'&&p.active).length,active);
  assert.equal(projects.filter(p=>!p.active).length,100-active);
 }
 for(const invalid of ['0','101','2.3','1e2','-1',''])assert.throws(()=>workload('mixed',invalid));
 assert.throws(()=>workload('unexpected'));
});

test('marker distinguishes cross-site responses and unexecuted PHP',()=>{
 const slug='load-012345abcdef-19';
 const a=probe({slug,runtime:'php'}),b=probe({slug:slug+'0',runtime:'static'});
 assert.notEqual(a.body,b.body);
 assert.notEqual(a.body,a.file.content);
 assert.equal(b.body,b.file.content);
 assert.throws(()=>probe({slug:"';",runtime:'php'}));
});

test('latency includes 503, transport errors and incorrect 200s',()=>{
 const rows=Array.from({length:97},()=>({ms:5,status:200,valid:true}));
 const s=summarize([...rows,{ms:200,status:200,valid:false},{ms:500,status:503,valid:false},{ms:30000,status:'timeout',valid:false}],32000);
 assert.equal(s.successful,97);
 assert.equal(s.http503,1);
 assert.equal(s.otherErrors,2);
 assert.equal(s.p99Ms,500);
 assert.equal(s.rps,100/32);
 assert.equal(s.successfulRps,97/32);
 assert.equal(s.statuses.timeout,1);
 assert.throws(()=>summarize([],100));
});

test('all active targets get whole rounds without exceeding client cap',async()=>{
 const targets=workload('mixed').projects.filter(p=>p.active);
 for(const limit of [10,30,50,100,300]){
  let pending=0,peak=0;
  const calls=new Map();
  const result=await wave(targets,limit,async target=>{
   calls.set(target,(calls.get(target)??0)+1);
   peak=Math.max(peak,++pending);
   await new Promise(resolve=>setImmediate(resolve));
   pending--;
   return {ms:1,status:target.runtime==='php'?503:200,valid:target.runtime==='static'};
  });
  const rounds=limit===300?2:1;
  assert.equal(peak,limit);
  assert.equal(calls.size,230);
  assert.deepEqual([...new Set(calls.values())],[rounds]);
  assert.equal(result.byRuntime.php.http503,30*rounds);
  assert.equal(result.byRuntime.static.successful,200*rounds);
 }
 await assert.rejects(wave(targets,301,()=>{}));
});
