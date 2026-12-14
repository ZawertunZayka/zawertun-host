import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';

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
 return {total,statuses,matchingResponses,successful,http503,otherErrors:total-successful-http503,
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
