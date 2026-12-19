import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';

// This function also runs in the disposable backend container. All dependencies
// are arguments because the test suite is not installed in the production image.
export async function seedUsers(tx,config,rows,termsVersion,createHash,fixtureIds=[]){
 // Same capacity lock and account defaults as the registration endpoints.
 await tx`select pg_advisory_xact_lock(1539869213)`;
 const [{count}]=await tx`select count(*)::int as count from users`;
 // The full VM run must start empty. A split PostgreSQL test may already
 // have committed a sibling batch from the same randomly generated cohort.
 if(config.STORAGE_MODE==='account'&&count!==0){
  if(!fixtureIds.length)return false;
  const [outside]=await tx`select id from users where id not in ${tx(fixtureIds)} limit 1`;
  if(outside)return false;
 }
 if(count+rows.length>config.MAX_USERS||config.MAX_PROJECTS<1)return false;
 for(const r of rows){
  await tx`insert into users(id,username,email,password_hash,email_verified,terms_version,terms_accepted_at,max_projects)
    values (${r.id},${r.username},${r.email},'fixture-no-password',true,${termsVersion},now(),${config.MAX_PROJECTS})`;
  await tx`insert into sessions(id,user_id,expires_at,created_at,auth_method,mfa_verified)
    values(${createHash('sha256').update(r.token).digest('hex')},${r.id},now()+interval '12 hours',now(),'local',false)`;
 }
 return true;
}

// The test runs on a fresh VM. Never accept another owner's pool, even when
// the aggregate byte count and the list of pool IDs happen to be correct.
export function accountInventory(status,projects){
 assert.ok(status.ok===true&&status.storage_mode==='account'&&!status.maintenance,'Account broker unavailable');
 assert.equal(status.max_projects,2,'Broker must enforce two sites per owner');
 assert.equal(status.account_quota_mb,512,'Expected a 512 MiB pool');
 assert.equal(status.active_storage_limit,160*1024**3,'Expected a 160 GiB active storage budget');
 const owners=projects.map(p=>p.account.id).sort();
 assert.equal(new Set(owners).size,projects.length,'Expected one site per fixture owner');
 assert.deepEqual(status.account_pool_ids,owners,'Unexpected pool inventory');
 assert.equal(status.active_storage_reserved,owners.length*512*1024**2,'Unexpected account disk reservation');
 const entries=projects.map(p=>[p.id,p.account.id]).sort(([a],[b])=>a<b?-1:a>b?1:0);
 const bindings=Object.fromEntries(entries);
 assert.equal(Object.keys(bindings).length,entries.length,'Duplicate fixture project');
 const digest=createHash('sha256').update(JSON.stringify(bindings)).digest('hex');
 assert.equal(status.routing_sha256,digest,'Unexpected storage routing bindings');
 return {pools:owners.length,reservedBytes:status.active_storage_reserved,limitBytes:status.active_storage_limit,
  freeBytes:status.disk_free,reserveBytes:status.disk_free_reserve,
  accountMiB:status.account_quota_mb,maxProjects:status.max_projects,archiveBytes:status.archive_storage_reserved};
}

// Account cleanup archives each site before releasing the empty owner pools.
// Budget for both inventories on the disposable VM, without assuming sparse files.
export function schoolVmBudget(machine,storage,owners){
 const gib=1024**3;
 assert.ok(Number.isInteger(machine.cpus)&&machine.cpus>=1&&machine.cpus<=4,'Expected at most 4 VM CPUs');
 assert.ok(Number.isSafeInteger(machine.memoryBytes)&&machine.memoryBytes>0&&machine.memoryBytes<=13*gib,
  'Expected at most 13 GiB of VM memory');
 assert.equal(owners,300,'Expected the full school cohort');
 assert.equal(storage.accountMiB,512);
 assert.equal(storage.pools,0);
 assert.equal(storage.reservedBytes,0);
 assert.equal(storage.archiveBytes,0);
 assert.ok(Number.isSafeInteger(storage.freeBytes)&&storage.freeBytes>=0,'Missing broker free space');
 assert.ok(Number.isSafeInteger(storage.reserveBytes)&&storage.reserveBytes>0,'Missing host reserve');
 const poolBytes=owners*storage.accountMiB*1024**2;
 const requiredBytes=2*poolBytes+storage.reserveBytes;
 assert.ok(Number.isSafeInteger(requiredBytes)&&storage.freeBytes>=requiredBytes,
  'Insufficient space for active pools, cleanup archives and host reserve');
 return {poolBytes,cleanupBytes:poolBytes,requiredBytes,headroomBytes:storage.freeBytes-requiredBytes};
}

// Runs inside the backend container. Never unlink shared images or archives.
// The broker refuses release if any binding, unclaimed file or mount remains.
export async function cleanupFixture(tx,r,storageMode,storage){
 const users=await tx`select id from users where id=${r.id} and username=${r.username} and email=${r.email}
  and role='user' and password_hash='fixture-no-password' for update`;
 if(users.length!==1)throw Error('Fixture identity mismatch');
 const [p]=await tx`select count(*)::int as n from projects where user_id=${r.id}`;
 if(p.n!==0)throw Error('Fixture projects remain');
 if(storageMode==='account'){
  const released=await storage({op:'account-release',account:r.id});
  if(released?.ok!==true)throw Error('Account pool release failed');
 }else if(storageMode!=='project')throw Error('Unexpected storage mode');
 await tx`delete from audit_logs where user_id=${r.id}`;
 await tx`delete from users where id=${r.id}`;
}

export function workload(profile='php',active=profile==='mixed'?'30':'300'){
 assert.ok(['mixed','php'].includes(profile),'Expected mixed or php profile');
 const mixed=profile==='mixed',activePhp=Number(active);
 assert.ok(String(activePhp)===active && Number.isInteger(activePhp) &&
   (mixed ? activePhp>=1&&activePhp<=100 : activePhp===300),'Invalid active PHP count');
 const staticCount=mixed?200:0;
 const projects=Array.from({length:300},(_,i)=>({
  runtime:i<staticCount?'static':'php',
  execution_mode:i<staticCount?'static':'docker',
  active:i<staticCount||i>=300-activePhp
 }));
 return {profile,staticCount,phpCount:300-staticCount,activePhp,clients:mixed?[10,30,50,100,300]:[300],projects};
}

// Separate response bodies distinguish another customer's page and raw PHP source.
export function probe({slug,runtime}){
 assert.match(slug,/^load-[a-f0-9]{12}-[0-9]{1,3}$/);
 const body='ZSTI-'+slug;
 return {body,file:runtime==='php'
  ? {path:'index.php',content:"<?php echo '"+body+"';"}
  : {path:'index.html',content:body}};
}

export function summarize(outcomes,elapsed){
 assert.ok(outcomes.length && Number.isFinite(elapsed) && elapsed>0);
 const durations=[],statuses=Object.create(null);
 let successful=0,matchingResponses=0;
 for(const {ms,status,valid} of outcomes){
  assert.ok(Number.isFinite(ms)&&ms>=0);
  durations.push(ms);
  statuses[status]=(statuses[status]??0)+1;
  if(valid)matchingResponses++;
  if(status===200&&valid)successful++;
 }
 durations.sort((a,b)=>a-b);
 const total=outcomes.length;
 const percentile=p=>durations[Math.ceil(p*total)-1];
 const http503=statuses[503]??0;
 return {total,statuses,matchingResponses,successful,http503,http429:statuses[429]??0,otherErrors:total-successful-http503,
  successRate:successful/total,totalMs:elapsed,rps:total*1000/elapsed,successfulRps:successful*1000/elapsed,
  p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99)};
}

export async function wave(targets,clients,request){
 assert.ok(targets.length>0&&Number.isInteger(clients)&&clients>0&&clients<=300);
 // Every active project receives one full pass per round, including small waves.
 const total=Math.ceil(clients/targets.length)*targets.length;
 const start=performance.now(),outcomes=[];
 let next=0;
 async function worker(){
  while(next<total){
   const target=targets[next++%targets.length];
   const outcome=await request(target);
   outcomes.push({...outcome,runtime:target.runtime});
  }
 }
 await Promise.all(Array.from({length:clients},worker));
 const elapsed=performance.now()-start;
 const byRuntime={};
 for(const runtime of ['static','php']){
  const rows=outcomes.filter(row=>row.runtime===runtime);
  if(rows.length)byRuntime[runtime]=summarize(rows,elapsed);
 }
 return {clients,...summarize(outcomes,elapsed),byRuntime};
}

// Long runs retain bounded latency histograms, never a list of requests.
// Bucket upper bounds are in whole milliseconds. Overflow is reported explicitly.
export function soakOptions(minutes='0',clients='30',maxRps='0'){
 assert.match(minutes,/^(0|[1-9][0-9]{0,2})$/);
 assert.ok(Number(minutes)<=480,'Soak duration exceeds the fixture session budget');
 assert.ok(['10','30','50','100','300'].includes(clients));
 assert.match(maxRps,/^(0|[1-9][0-9]{0,2}|1000)$/);
 return {durationMs:Number(minutes)*60000,clients:Number(clients),maxRps:Number(maxRps)};
}

export async function soak(targets,{durationMs,clients,maxRps=0},request,{
 now=()=>performance.now(),sleep=delay,stop=()=>false,checkpoint=()=>{}
}={}){
 assert.ok(targets.length&&Number.isInteger(clients)&&clients>0&&clients<=300);
 assert.ok(Number.isInteger(durationMs)&&durationMs>0&&durationMs<=480*60000);
 assert.ok(Number.isInteger(maxRps)&&maxRps>=0&&maxRps<=1000);
 const aggregate=latencyMeter();
 const byRuntime=new Map();
 for(const {runtime} of targets){
  if((runtime==='static'||runtime==='php')&&!byRuntime.has(runtime))byRuntime.set(runtime,latencyMeter());
 }
 const start=now(),end=start+durationMs;
 let next=0,checkpointAt=start+60000,failure;
 // Serialize start permits only, never HTTP requests. One timer across the
 // workers, and missed intervals are discarded instead of saved as credits.
 let gate=Promise.resolve(),allowedAt=start;
 async function permit(){
  while(!failure&&!stop()){
   const time=now();
   if(time>=end)return false;
   if(time>=allowedAt){
    allowedAt=time+1000/maxRps;
    return true;
   }
   await sleep(Math.ceil(Math.min(end,allowedAt)-time));
  }
  return false;
 }
 async function worker(){
  try{
   while(!failure&&!stop()&&now()<end){
    if(maxRps){
     gate=gate.then(permit);
     if(!await gate||failure||stop()||now()>=end)break;
    }
    const target=targets[next++%targets.length];
    const outcome=await request(target);
    aggregate.record(outcome);
    byRuntime.get(target.runtime)?.record(outcome);
    const time=now();
    if(time>=checkpointAt){
     checkpointAt=time+60000;
     checkpoint({elapsedMs:time-start,...aggregate.counts()});
    }
   }
  }catch(error){failure=error;}
 }
 await Promise.all(Array.from({length:clients},worker));
 if(failure)throw failure;
 const totalMs=now()-start;
 return {durationMs,clients,maxRps,totalMs,interrupted:stop(),...aggregate.report(totalMs),
  byRuntime:Object.fromEntries([...byRuntime].map(([key,meter])=>[key,meter.report(totalMs)]))};
}

function latencyMeter(){
 const histogram=new Float64Array(60001);
 const statuses=Object.create(null);
 let total=0,successful=0,overflow=0,bodyMismatches=0;
 function record({status,valid,ms}){
  assert.ok(Number.isFinite(ms)&&ms>=0);
  if(ms>60000)overflow++;
  else histogram[Math.ceil(ms)]++;
  statuses[status]=(statuses[status]??0)+1;
  total++;
  if(status===200){
   if(valid)successful++;
   else bodyMismatches++;
  }
 }
 function quantile(p){
  let remaining=Math.ceil(total*p);
  if(!remaining)return null;
  for(let i=0;i<histogram.length;i++){
   remaining-=histogram[i];
   if(remaining<=0)return i;
  }
  return null;
 }
 function counts(){return {total,successful,http503:statuses[503]??0,http429:statuses[429]??0,bodyMismatches};}
 function report(totalMs){
  return {...counts(),statuses,otherErrors:total-successful-(statuses[503]??0),
   successRate:total?successful/total:0,rps:totalMs?1000*total/totalMs:0,
   successfulRps:totalMs?1000*successful/totalMs:0,
   latencyOverflowAbove60s:overflow,p50Ms:quantile(.5),p95Ms:quantile(.95),p99Ms:quantile(.99)};
 }
 return {record,counts,report};
}

// Linux aggregate CPU ticks. Guest ticks are already included in user/nice.
// A short wave may end before a tick, and Linux iowait can decrease.
export function resourceWindow(before,after){
 const ticks=sample=>{
  const [label,...values]=sample.cpu.trim().split(/\s+/);
  assert.equal(label,'cpu');
  const fields=values.slice(0,8).map(Number);
  assert.ok(fields.length===8&&fields.every(n=>Number.isSafeInteger(n)&&n>=0));
  assert.ok(Number.isSafeInteger(sample.availableKiB)&&sample.availableKiB>=0);
  assert.ok(Number.isSafeInteger(sample.oomKills)&&sample.oomKills>=0);
  return fields;
 };
 const start=ticks(before),delta=ticks(after).map((n,i)=>n-start[i]);
 assert.ok(after.oomKills>=before.oomKills,'VM OOM counter reset');
 const total=delta.reduce((a,b)=>a+b,0);
 const valid=total>0&&delta.every(n=>n>=0);
 return {before,after,diskIO:before.disk&&after.disk?diskWindow(before.disk,after.disk):null,
  oomKills:after.oomKills-before.oomKills,
  cpuBusyPercent:valid?100*(total-delta[3]-delta[4]-delta[7])/total:null,
  ioWaitPercent:valid?100*delta[4]/total:null};
}

// Linux diskstats uses 512-byte sectors even when a device has 4 KiB blocks.
// Keep each partition, mapper and disk separate. Adding them double-counts IO.
export function diskWindow(before,after){
 function parse(rows){
  const devices=new Map();
  for(const row of rows){
   const [major,minor,name,...stats]=row.trim().split(/\s+/);
   assert.ok(/^\d+$/.test(major)&&/^\d+$/.test(minor)&&name&&stats.length>=11,'Invalid diskstats row');
   const key=major+':'+minor;
   assert.ok(!devices.has(key),'Duplicate device in diskstats');
   const counters=[0,2,4,6,9,10].map(i=>Number(stats[i]));
   assert.ok(counters.every(n=>Number.isSafeInteger(n)&&n>=0),'Invalid device counters');
   devices.set(key,{name,counters});
  }
  return devices;
 }
 const start=parse(before),end=parse(after);
 return [...new Set([...start.keys(),...end.keys()])].map(device=>{
  const a=start.get(device),b=end.get(device);
  const identity={device,name:b?.name??a.name};
  if(!a||!b||a.name!==b.name)return {...identity,unavailable:'device-changed'};
  const delta=b.counters.map((n,i)=>n-a.counters[i]);
  if(delta.some(n=>n<0))return {...identity,unavailable:'counter-reset'};
  const [reads,readSectors,writes,writeSectors,busyMs,weightedMs]=delta;
  const readBytes=readSectors*512,writeBytes=writeSectors*512;
  assert.ok(Number.isSafeInteger(readBytes)&&Number.isSafeInteger(writeBytes));
  return {...identity,reads,writes,readBytes,writeBytes,busyMs,weightedMs};
 });
}

// Capture only immutable IDs, start times and health counters. Never serialize
// docker inspect JSON, which would contain secrets from container environments.
export function runningInventory(output){
 const inventory=new Map();
 for(const row of output.trim().split('\n')){
  const [id,running,count,started,oom,...extra]=row.trim().split(/\s+/);
  assert.match(id,/^[a-f0-9]{64}$/);
  assert.ok(!inventory.has(id)&&!extra.length,'Ambiguous container sample');
  assert.ok(['true','false'].includes(running)&&['true','false'].includes(oom));
  assert.ok(/^\d+$/.test(count)&&Number.isSafeInteger(Number(count)));
  assert.ok(Number.isFinite(Date.parse(started)));
  inventory.set(id,{running:running==='true',restarts:Number(count),started,oom:oom==='true'});
 }
 return inventory;
}

export function containerWindow(before,after){
 assert.ok(before.size>0,'Missing initial container sample');
 let restarts=0,stopped=0,missing=0,restarted=0,oomKilled=0;
 for(const [id,initial] of before){
  assert.ok(initial.running&&!initial.oom,'Unhealthy initial container');
  const current=after.get(id);
  if(!current){missing++;continue;}
  if(!current.running)stopped++;
  if(current.oom)oomKilled++;
  // Docker may reset RestartCount on a manual restart. StartedAt is a
  // separate signal and is compared at full Docker timestamp precision.
  if(current.started!==initial.started||current.restarts!==initial.restarts)restarted++;
  restarts+=Math.max(0,current.restarts-initial.restarts);
 }
 return {tracked:before.size,restarts,restarted,stopped,missing,oomKilled,
  stable:restarted+stopped+missing+oomKilled===0};
}
