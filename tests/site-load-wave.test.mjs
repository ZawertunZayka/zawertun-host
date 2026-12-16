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

test('soak counts all requests across checkpoints and reports latency overflow',async()=>{
 const {soak,soakOptions}=await import('./site-load-wave.mjs');
 assert.equal(soakOptions('60').durationMs,3600000);
 for(const invalid of ['-1','481','1e2','1.5'])assert.throws(()=>soakOptions(invalid));
 assert.throws(()=>soakOptions('60','301'));
 let time=0;
 const snapshots=[];
 const stats=await soak([1,2],{durationMs:120000,clients:1},async id=>{
  time+=30000;
  return id===1?{status:200,valid:true,ms:2.5}:{status:503,valid:false,ms:61000};
 },{now:()=>time,checkpoint:s=>snapshots.push(s)});
 assert.deepEqual(snapshots.map(s=>s.total),[2,4]);
 assert.equal(stats.total,4);
 assert.equal(stats.http503,2);
 assert.equal(stats.successRate,.5);
 assert.equal(stats.p50Ms,3);
 assert.equal(stats.p99Ms,null);
 assert.equal(stats.latencyOverflowAbove60s,2);
});

test('soak drains in-flight requests on stop and checkpoint failure',async()=>{
 const {soak}=await import('./site-load-wave.mjs');
 let pending=0,done=0;
 const request=async()=>{
  pending++;
  await new Promise(resolve=>setImmediate(resolve));
  pending--;done++;
  return {status:200,valid:false,ms:2};
 };
 const stats=await soak([1],{durationMs:60000,clients:10},request,{stop:()=>done>0});
 assert.equal(stats.interrupted,true);
 assert.equal(stats.otherErrors,10);
 assert.equal(pending,0);
 done=0;
 await assert.rejects(soak([1],{durationMs:120000,clients:10},request,{
  now:()=>done*60000,checkpoint:()=>{throw Error('disk full');}
 }),/disk full/);
 assert.equal(pending,0);
});

test('mixed soak exposes PHP failures and wrong bodies hidden by fast static traffic',async()=>{
 const {soak}=await import('./site-load-wave.mjs');
 let time=0;
 const targets=[{runtime:'static'},{runtime:'php'}];
 const result=await soak(targets,{durationMs:4000,clients:1},async target=>{
  time+=1000;
  if(target.runtime==='static')return {status:200,valid:true,ms:1.2};
  return {status:time===2000?503:200,valid:false,ms:time===2000?70000:300};
 },{now:()=>time});
 const {php,static:files}=result.byRuntime;
 assert.equal(files.successfulRps,.5);
 assert.equal(files.p99Ms,2);
 assert.equal(php.total,2);
 assert.equal(php.p50Ms,300);
 assert.equal(php.p99Ms,null);
 assert.equal(php.latencyOverflowAbove60s,1);
 assert.equal(php.successful,0);
 assert.equal(php.bodyMismatches,1);
 assert.equal(php.http503,1);
 assert.equal(result.otherErrors,1);
 assert.equal(result.bodyMismatches,1);
 assert.equal(result.rps,php.rps+files.rps);
});

test('VM windows exclude guest double counting, stolen time, idle and IO wait',async()=>{
 const {resourceWindow}=await import('./site-load-wave.mjs');
 const before={cpu:'cpu  10 0 0 0 1 0 0 0 1 0',oomKills:4,availableKiB:1024};
 const after={cpu:'cpu  40 1 4 40 11 2 3 10 25 1',oomKills:5,availableKiB:512};
 const window=resourceWindow(before,after);
 assert.equal(window.cpuBusyPercent,40);
 assert.equal(window.ioWaitPercent,10);
 assert.equal(window.oomKills,1);
 assert.equal(window.before.availableKiB,1024);
 assert.equal(window.after.availableKiB,512);
 assert.equal(resourceWindow(before,before).cpuBusyPercent,null);
 assert.equal(resourceWindow(before,{...after,cpu:'cpu 40 1 4 40 0 2 3 10'}).ioWaitPercent,null);
 assert.throws(()=>resourceWindow(before,{...after,oomKills:0}),/reset/);
 assert.throws(()=>resourceWindow(before,{...after,cpu:'cpu 10'}));
 assert.throws(()=>resourceWindow(before,{...after,availableKiB:NaN}));
});
