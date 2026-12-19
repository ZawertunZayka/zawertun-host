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

test('paced soak limits aggregate starts, retains every 429 and respects the client cap',async()=>{
 const {soak,soakOptions}=await import('./site-load-wave.mjs');
 assert.equal(soakOptions('60').maxRps,0);
 assert.equal(soakOptions('60','30','30').maxRps,30);
 for(const invalid of ['','01','-1','1.5','2e1','1001'])assert.throws(()=>soakOptions('60','30',invalid));
 const targets=[{runtime:'static'},{runtime:'php'}];
 const starts=[],checkpoints=[];
 let clock=0,running=0,peak=0;
 const stats=await soak(targets,{durationMs:60000,clients:3,maxRps:2},async target=>{
  starts.push(clock);
  peak=Math.max(peak,++running);
  await new Promise(resolve=>setImmediate(resolve));
  running--;
  return target.runtime==='static'?{status:429,valid:false,ms:100}:{status:200,valid:true,ms:3};
 },{now:()=>clock,sleep:async ms=>{clock+=ms;},checkpoint:row=>checkpoints.push(row)});
 assert.deepEqual(starts,Array.from({length:120},(_,i)=>i*500));
 assert.equal(peak,3);
 assert.equal(running,0);
 assert.equal(stats.maxRps,2);
 assert.equal(stats.http429,60);
 assert.equal(stats.byRuntime.static.http429,60);
 assert.equal(stats.byRuntime.php.http429,0);
 assert.equal(stats.successRate,.5);
 assert.equal(stats.p95Ms,100);
 assert.equal(checkpoints.at(-1).http429,60);
 const short=summarize([{status:429,valid:false,ms:12}],12);
 assert.equal(short.http429,1);
 assert.equal(short.successful,0);
});

test('paced soak discards delayed permits and never starts after stop or deadline',async()=>{
 const {soak}=await import('./site-load-wave.mjs');
 let clock=0,interrupt=false;
 const starts=[];
 const options={durationMs:1000,clients:10,maxRps:10};
 const request=async()=>{
  starts.push(clock);
  return {status:200,valid:true,ms:1};
 };
 const stats=await soak([1],options,request,{
  now:()=>clock,sleep:async ms=>{clock+=ms+(clock===0?550:0);}
 });
 assert.deepEqual(starts,[0,650,750,850,950]);
 assert.equal(stats.totalMs,1000);
 starts.length=0;
 const stopped=await soak([1],options,request,{
  now:()=>clock,sleep:async ms=>{clock+=ms;interrupt=true;},stop:()=>interrupt
 });
 assert.equal(stopped.interrupted,true);
 assert.deepEqual(starts,[1000]);
});

test('fixture seed serializes account capacity checks and uses the configured per-user quota',async()=>{
 const {seedUsers}=await import('./site-load-wave.mjs');
 const {createHash}=await import('node:crypto');
 const log=[];
 const rows=[{id:'one',username:'first',email:'first@example.test',token:'test-key'}];
 const tx=async(parts,...values)=>{
  log.push([parts.join('?'),values]);
  return [{count:299}];
 };
 for(const cfg of [{MAX_USERS:299,MAX_PROJECTS:1},{MAX_USERS:300,MAX_PROJECTS:0}]){
  assert.equal(await seedUsers(tx,cfg,rows,'v1',createHash),false);
  assert.equal(log.length,2);
  assert.match(log[0][0],/pg_advisory_xact_lock\(1539869213\)/);
  assert.match(log[1][0],/count.*from users/);
  log.length=0;
 }
 assert.equal(await seedUsers(tx,{MAX_USERS:300,MAX_PROJECTS:1},rows,'v1',createHash),true);
 assert.equal(log.length,4);
 assert.match(log[2][0],/insert into users/);
 assert.equal(log[2][1].at(-1),1);
 assert.match(log[3][0],/insert into sessions/);
 assert.equal(log[3][1][0],createHash('sha256').update(rows[0].token).digest('hex'));
});

test('school profile checks 300 distinct broker pools and project-to-owner routing, including stopped PHP',async()=>{
 const {accountInventory}=await import('./site-load-wave.mjs');
 const {createHash}=await import('node:crypto');
 const keys=workload('mixed').projects.map((_,i)=>({
  id:'project-'+String(i).padStart(3,'0'),account:{id:'owner-'+String(i).padStart(3,'0')}
 }));
 const status={
  ok:true,storage_mode:'account',max_projects:2,account_quota_mb:512,active_storage_limit:160*1024**3,
  active_storage_reserved:150*1024**3,archive_storage_reserved:0,
  account_pool_ids:keys.map(p=>p.account.id),
  routing_sha256:createHash('sha256').update(JSON.stringify(Object.fromEntries(keys.map(p=>[p.id,p.account.id])))).digest('hex'),
 };
 assert.equal(accountInventory(status,[...keys].reverse()).reservedBytes,150*1024**3);
 const swapped=keys.map((p,i)=>({...p,account:keys[(i+1)%keys.length].account}));
 assert.throws(()=>accountInventory(status,swapped),/routing/);
 assert.throws(()=>accountInventory(status,[keys[0],...keys]),/one site/);
 assert.throws(()=>accountInventory(status,[{...keys[0],id:keys[1].id},...keys.slice(1)]),/Duplicate/);
 for(const change of [{max_projects:5},{account_quota_mb:1200},{active_storage_limit:120*1024**3},
  {active_storage_reserved:0},{account_pool_ids:[]},{storage_mode:'project'},{maintenance:true},{ok:false}]){
  assert.throws(()=>accountInventory({...status,...change},keys));
 }
 const empty={...status,account_pool_ids:[],active_storage_reserved:0,routing_sha256:createHash('sha256').update('{}').digest('hex')};
 assert.equal(accountInventory(empty,[]).pools,0);
});

test('account fixtures require an empty user database even when registration would allow more',async()=>{
 const {seedUsers}=await import('./site-load-wave.mjs');
 const queries=[];
 const tx=async parts=>{queries.push(parts.join('?'));return [{count:1}]};
 assert.equal(await seedUsers(tx,{STORAGE_MODE:'account',MAX_USERS:500,MAX_PROJECTS:2},[{}]),false);
 assert.equal(queries.length,2);
 assert.ok(queries.every(q=>!q.includes('insert')));
});

test('shared fixture cleanup locks and verifies identity, requires an empty account and broker acknowledgement',async()=>{
 const {cleanupFixture}=await import('./site-load-wave.mjs');
 const fixture={id:'owner',username:'load_name',email:'load@example.test'};
 async function run({mode='account',found=true,projects=0,ok=true}={}){
  const events=[];
  const tx=async(parts,...values)=>{
   const q=parts.join('?');
   if(q.startsWith('select id')){
    assert.match(q,/role='user' and password_hash='fixture-no-password' for update/);
    assert.deepEqual(values,[fixture.id,fixture.username,fixture.email]);
    events.push('locked');
    return found?[fixture]:[];
   }
   if(q.includes('from projects')){events.push('checked');return [{n:projects}];}
   events.push(q);
  };
  const storage=async request=>{
   assert.deepEqual(request,{op:'account-release',account:fixture.id});events.push('released');return {ok};
  };
  const task=cleanupFixture(tx,fixture,mode,storage);
  if(!found||projects||!ok||mode==='other')await assert.rejects(task,/identity|projects remain|release failed|storage mode/);
  else await task;
  return events;
 }
 assert.deepEqual(await run({found:false}),['locked']);
 for(const cfg of [{projects:1},{mode:'other'}])assert.deepEqual(await run(cfg),['locked','checked']);
 assert.deepEqual(await run({ok:false}),['locked','checked','released']);
 const removed=['delete from audit_logs where user_id=?','delete from users where id=?'];
 assert.deepEqual(await run({mode:'project'}),['locked','checked',...removed]);
 assert.deepEqual(await run(),['locked','checked','released',...removed]);
});

test('split SQL seeding refuses accounts outside the current fixture cohort',async()=>{
 const {seedUsers}=await import('./site-load-wave.mjs');
 let checked=false;
 const tx=(query,...values)=>{
  if(!query.raw)return query;
  const text=query.join('?');
  if(text.includes('advisory'))return [];
  if(text.includes('count(*)'))return [{count:1}];
  assert.match(text,/where id not in/);
  assert.deepEqual(values,[['sibling','new']]);
  checked=true;
  return [{id:'foreign'}];
 };
 assert.equal(await seedUsers(tx,{STORAGE_MODE:'account',MAX_USERS:500,MAX_PROJECTS:2},
  [{id:'new'}],null,null,['sibling','new']),false);
 assert.ok(checked);
});

test('school run budgets cleanup before seeding and rejects an oversized test machine',async()=>{
 const {schoolVmBudget,accountInventory}=await import('./site-load-wave.mjs');
 const {createHash}=await import('node:crypto');
 const gib=1024**3;
 const vm={cpus:4,memoryBytes:13*gib};
 const status={
  ok:true,storage_mode:'account',max_projects:2,account_quota_mb:512,active_storage_limit:160*gib,
  disk_free:305*gib,disk_free_reserve:5*gib,active_storage_reserved:0,archive_storage_reserved:0,
  account_pool_ids:[],routing_sha256:createHash('sha256').update('{}').digest('hex'),
 };
 const storage=accountInventory(status,[]);
 assert.deepEqual(schoolVmBudget(vm,storage,300),{
  poolBytes:150*gib,cleanupBytes:150*gib,requiredBytes:305*gib,headroomBytes:0,
 });
 for(const change of [{cpus:5},{cpus:0},{memoryBytes:vm.memoryBytes+1},{memoryBytes:NaN}]){
  assert.throws(()=>schoolVmBudget({...vm,...change},storage,300));
 }
 for(const change of [{freeBytes:305*gib-1},{freeBytes:undefined},{reserveBytes:0},{reserveBytes:6*gib},
  {archiveBytes:1},{pools:1},{reservedBytes:512*1024**2}]){
  assert.throws(()=>schoolVmBudget(vm,{...storage,...change},300));
 }
 assert.throws(()=>schoolVmBudget(vm,storage,299));
});

test('disk windows keep layers separate and mark reset or hot-plugged devices',async()=>{
 const {diskWindow}=await import('./site-load-wave.mjs');
 const start='  8  0 sda 11 0 100 0 20 0 500 0 2 50 80 0 0';
 const end='8 0 sda 14 0 102 0 24 0 508 0 0 60 101 0 0';
 const partition=end.replace('0 sda','1 sda1');
 const [device,extra]=diskWindow([start],[end,partition]);
 assert.deepEqual(device,{device:'8:0',name:'sda',reads:3,writes:4,readBytes:1024,writeBytes:4096,busyMs:10,weightedMs:21});
 assert.equal(extra.unavailable,'device-changed');
 assert.equal(diskWindow([partition],[])[0].unavailable,'device-changed');
 assert.equal(diskWindow([end],[start])[0].unavailable,'counter-reset');
 assert.equal(diskWindow([end],[end.replace('sda','sdb')])[0].unavailable,'device-changed');
 assert.throws(()=>diskWindow([end,end],[]),/Duplicate/);
 assert.throws(()=>diskWindow(['8 0 sda 3'],[]),/Invalid/);
});

test('container samples catch lost and manually restarted processes even if RestartCount resets',async()=>{
 const {runningInventory,containerWindow}=await import('./site-load-wave.mjs');
 const row=(id,options={})=>id.repeat(64)+' '+(options.running??true)+' '+(options.count??2)+
  ' 2026-12-19T13:15:00.00000000'+(options.ns??1)+'Z '+(options.oom??false);
 const before=runningInventory(['a','b','c','d'].map(id=>row(id)).join('\n'));
 assert.ok(containerWindow(before,before).stable);
 const after=runningInventory([row('a',{ns:2,count:0}),row('b',{running:false,oom:true}),
  row('c',{count:5}),row('e')].join('\n'));
 assert.deepEqual(containerWindow(before,after),{tracked:4,restarts:3,restarted:2,stopped:1,missing:1,
  oomKilled:1,stable:false});
 assert.throws(()=>containerWindow(after,before),/Unhealthy/);
 assert.throws(()=>runningInventory(row('a')+'\n'+row('a')),/Ambiguous/);
 assert.throws(()=>runningInventory(''));
});
