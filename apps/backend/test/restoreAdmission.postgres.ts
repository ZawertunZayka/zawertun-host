import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import postgres from 'postgres';
import {readFile} from 'node:fs/promises';
import {managedPhpResolver,routingProjects} from '../src/projectProxy.js';
import {resumeRestoredRuntime} from '../src/restoreAdmission.js';

test('restore admission rechecks current owner/project and serializes account blocking with start',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 const settings={host:process.env.PG_HOST??'127.0.0.1',port:Number(process.env.PG_PORT??5432),username:process.env.PG_USER??'zawertun',database:process.env.PG_DATABASE??'zawertun',password:process.env.PG_PASSWORD,max:2,onnotice:()=>{}};
 const admin=postgres({...settings,max:1}),schema='restore_admission_'+randomUUID().replaceAll('-','');
 const first=postgres({...settings,connection:{search_path:schema}}),second=postgres({...settings,connection:{search_path:schema}});
 const owner=randomUUID(),other=randomUUID(),id=randomUUID(),input={projectId:id,ownerId:owner,state:'running',runtime:'php'};
 let starts=0;const start=async()=>{starts++;};
 try{
  await admin`create schema ${admin(schema)}`;
  await first.unsafe(`CREATE TABLE users(id uuid PRIMARY KEY,disabled boolean NOT NULL DEFAULT false,banned boolean NOT NULL DEFAULT false,banned_until timestamptz);CREATE TABLE projects(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),slug text NOT NULL DEFAULT 'student-site',runtime text NOT NULL,execution_mode text NOT NULL,status text NOT NULL);`);
  await first`insert into users(id) values(${owner}),(${other})`;
  await first`insert into projects(id,user_id,runtime,execution_mode,status) values(${id},${owner},'php','docker','running')`;
  await first`alter table projects add column container_id text`;
  const migration=await first.reserve();
  try{await migration.unsafe(await readFile(new URL('../../../rust/crates/runtime-store/migrations/001_create_intents.sql',import.meta.url),'utf8'));}finally{migration.release();}
  const resolve=managedPhpResolver(first,'example.test'),host='student-site.example.test';
  assert.equal(await resolve(host),null);
  await first`insert into rust_project_intents(project_id,epoch,revision,desired) values(${id},${id},0,'enabled')`;
  assert.equal(await resolve(host),null);
  await first`update projects set container_id=${'a'.repeat(64)} where id=${id}`;
  const binding=await resolve(host);
  assert.equal(binding?.project,id);
  assert.equal(binding?.owner,owner);
  assert.equal(binding?.epoch,id);
  assert.equal(binding?.revision,'0');
  for(const otherHost of [host+'.other.test','other.example.test','student-site.example.test:8080','sub.'+host]){
   assert.equal(await resolve(otherHost),null);
  }
  await first`update rust_project_intents set desired='manual_stopped',revision=1 where project_id=${id}`;
  assert.equal(await resolve(host),null);
  await first`update rust_project_intents set desired='enabled',revision=2 where project_id=${id}`;
  assert.equal((await resolve(host))?.revision,'2');
  assert.equal(await resumeRestoredRuntime(first,input,start),true);assert.equal(starts,1);
  assert.deepEqual((await routingProjects(first)).map(row=>row.id),[id]);
  await first`update users set disabled=true where id=${owner}`;
  assert.equal(await resolve(host),null);
  assert.equal(await resumeRestoredRuntime(first,input,start),false);assert.equal(starts,1);
  assert.deepEqual(await routingProjects(first),[]);
  await first`update users set disabled=false,banned=true,banned_until=null where id=${owner}`;
  assert.equal(await resolve(host),null);
  assert.equal(await resumeRestoredRuntime(first,input,start),false);
  assert.deepEqual(await routingProjects(first),[]);
  await first`update users set banned_until=now()+interval '1 hour' where id=${owner}`;
  assert.equal(await resolve(host),null);
  assert.equal(await resumeRestoredRuntime(first,input,start),false);
  assert.deepEqual(await routingProjects(first),[]);
  await first`update users set banned_until=now()-interval '1 second' where id=${owner}`;
  assert.equal(await resumeRestoredRuntime(first,input,start),true);assert.equal(starts,2);
  assert.deepEqual((await routingProjects(first)).map(row=>row.id),[id]);
  assert.equal((await resolve(host))?.owner,owner);
  await first`update projects set status='stopped' where id=${id}`;
  assert.equal(await resolve(host),null);
  assert.equal(await resumeRestoredRuntime(first,input,start),false);
  await first`update projects set status='deleting' where id=${id}`;
  await assert.rejects(resumeRestoredRuntime(first,input,start),{code:'RESTORE_RUNTIME_DRIFT'});
  await first`update projects set status='running',execution_mode='native_static' where id=${id}`;
  await assert.rejects(resumeRestoredRuntime(first,input,start),{code:'RESTORE_RUNTIME_DRIFT'});
  await first`update projects set execution_mode='docker',user_id=${other} where id=${id}`;
  await assert.rejects(resumeRestoredRuntime(first,input,start),{code:'RESTORE_RUNTIME_DRIFT'});
  await first`update projects set user_id=${owner},runtime='static' where id=${id}`;
  await assert.rejects(resumeRestoredRuntime(first,input,start),{code:'RESTORE_RUNTIME_DRIFT'});
  input.runtime='static';
  assert.equal(await resumeRestoredRuntime(first,input,start),true);assert.equal(starts,3);
  await assert.rejects(resumeRestoredRuntime(first,input,async()=>{throw Object.assign(new Error('PRIVATE DOCKER ENV'),{detail:'PRIVATE DOCKER ENV'});}),(error:any)=>error.code==='RESTORE_RUNTIME_START_FAILED'&&!error.message.includes('PRIVATE')&&error.detail===undefined&&error.cause===undefined);
  // The account row cannot change between the final check and accepted start.
  let release!:()=>void,accepted!:()=>void;const held=new Promise<void>(resolve=>{release=resolve}),ready=new Promise<void>(resolve=>{accepted=resolve});
  const restoring=resumeRestoredRuntime(first,input,async()=>{accepted();await held;});
  await ready;
  try{
   await assert.rejects(second.begin(async tx=>{await tx`set local lock_timeout='150ms'`;await tx`update users set disabled=true where id=${owner}`;}),(error:any)=>error.code==='55P03');
  }finally{release();}
  assert.equal(await restoring,true);
  await second`update users set disabled=true where id=${owner}`;
  assert.equal(await resumeRestoredRuntime(first,input,start),false);assert.equal(starts,3);
  // A locked project is not interpreted as authorization or a successful start.
  await second`update users set disabled=false where id=${owner}`;
  let unlock!:()=>void,locked!:()=>void;const holding=new Promise<void>(resolve=>{unlock=resolve}),lockReady=new Promise<void>(resolve=>{locked=resolve});
  const blocker=second.begin(async tx=>{await tx`select id from projects where id=${id} for update`;locked();await holding;});
  await lockReady;
  try{await assert.rejects(resumeRestoredRuntime(first,input,start),{code:'RESTORE_RUNTIME_UNCONFIRMED'});}finally{unlock();await blocker;}
  assert.equal(starts,3);
  assert.equal(await resumeRestoredRuntime(first,input,start),true);assert.equal(starts,4);
 }finally{await first.end();await second.end();await admin`drop schema if exists ${admin(schema)} cascade`;await admin.end();}
});
