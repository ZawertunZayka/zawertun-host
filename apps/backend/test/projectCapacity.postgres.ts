import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import postgres from 'postgres';
import {projectRequestMigration} from '../src/projectRequestSchema.js';
import {reserveProject,readProjectCapacity,type ProjectReservationInput} from '../src/projectCapacity.js';

test('project slots, fresh owner quota and disk allocation are reserved atomically across independent pools',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true','requires explicitly disposable PostgreSQL');
 const settings={host:process.env.PG_HOST??'127.0.0.1',port:Number(process.env.PG_PORT??5432),username:process.env.PG_USER??'zawertun',database:process.env.PG_DATABASE??'zawertun',password:process.env.PG_PASSWORD,max:4,onnotice:()=>{}};
 const admin=postgres({...settings,max:1});
 const schema='capacity_'+randomUUID().replaceAll('-','');
 const first=postgres({...settings,connection:{search_path:schema}}),second=postgres({...settings,connection:{search_path:schema}});
 const owner=randomUUID(),other=randomUUID();
 const limits={total:3,static:2,php:2};
 const input=(runtime:'static'|'php',ownerId=owner):ProjectReservationInput=>({ownerId,runtime,name:'Fixture',slug:'fixture-'+randomUUID(),executionMode:runtime==='static'?'static':'docker',memoryMb:128,userStorageMb:500,projectStorageMb:500});
 try{
  await admin`create schema ${admin(schema)}`;
  await first.unsafe(`CREATE TABLE users(id uuid PRIMARY KEY,max_projects integer NOT NULL,disabled boolean NOT NULL DEFAULT false,banned boolean NOT NULL DEFAULT false,banned_until timestamptz); CREATE TABLE projects(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),name text NOT NULL,slug text UNIQUE NOT NULL,runtime text NOT NULL,execution_mode text NOT NULL,status text NOT NULL,memory_mb integer NOT NULL,storage_mb integer NOT NULL);`);
  await first.unsafe(projectRequestMigration);
  await first`insert into users(id,max_projects) values(${owner},10),(${other},10)`;
  const attempts=await Promise.allSettled(Array.from({length:12},(_,i)=>reserveProject(i%2?first:second,input('static'),limits)));
  assert.equal(attempts.filter(x=>x.status==='fulfilled').length,2,'global type limit must hold across independent connection pools');
  assert.equal(attempts.filter(x=>x.status==='rejected'&&x.reason.code==='PROJECT_TYPE_CAPACITY_REACHED').length,10);
  const [reservation]=await first`select status from projects limit 1`;
  assert.equal(reservation.status,'creating');
  await first`update projects set status='stopped'`;
  assert.equal((await readProjectCapacity(second,limits)).static.available,0,'stopped projects continue occupying slots');
  const dynamic=await reserveProject(second,input('php',other),limits);
  assert.equal(dynamic.status,'creating');
  await assert.rejects(reserveProject(first,input('php',other),limits),(e:any)=>e.code==='PROJECT_TOTAL_CAPACITY_REACHED');
  await first`update projects set status='suspended' where id=${dynamic.id}`;
  assert.equal((await readProjectCapacity(first,limits)).total.available,0,'suspended projects continue occupying slots');
  assert.equal((await readProjectCapacity(first,{total:1,static:1,php:1})).total.used,3);
  await assert.rejects(reserveProject(second,input('static'),{total:1,static:1,php:1}));
  await first`delete from projects`;
  await first`update users set max_projects=1 where id=${owner}`;
  const ownerAttempts=await Promise.allSettled([reserveProject(first,input('php'),limits),reserveProject(second,input('php'),limits)]);
  assert.equal(ownerAttempts.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(ownerAttempts.filter(x=>x.status==='rejected'&&x.reason.message==='Project quota reached').length,1);
  await first`delete from projects`;
  await first`update users set max_projects=10,disabled=true where id=${owner}`;
  await assert.rejects(reserveProject(first,input('static'),limits),(e:any)=>e.statusCode===403);
  await first`update users set disabled=false,banned=true,banned_until=null where id=${owner}`;
  await assert.rejects(reserveProject(second,input('static'),limits),(e:any)=>e.statusCode===403);
  await first`update users set banned_until=now()-interval '1 second',max_projects=2 where id=${owner}`;
  const allocated=await reserveProject(first,input('static'),limits);
  assert.equal(allocated.storage_mb,250,'remaining account disk is divided inside the reservation transaction');
  await first`update projects set storage_mb=500 where id=${allocated.id}`;
  await assert.rejects(reserveProject(second,input('php'),limits),(e:any)=>e.message==='Account storage quota reached');
  const [{count}]=await first`select count(*)::int as count from projects`;
  assert.equal(count,1,'failed disk admission must not leave a reservation');
  const duplicate=input('php',other);
  await reserveProject(first,duplicate,limits);
  await assert.rejects(reserveProject(second,duplicate,limits),(e:any)=>e.code==='23505');
  assert.equal((await readProjectCapacity(first,limits)).total.used,2);
  const previousStorageMode=process.env.STORAGE_MODE;
  process.env.STORAGE_MODE='account';
  try{
   await first`delete from projects`;
   await first`update users set max_projects=5,disabled=false,banned=false where id=${owner}`;
   const sharedLimits={total:10,static:10,php:10};
   const attempts=await Promise.allSettled(Array.from({length:6},(_,index)=>reserveProject(index%2?first:second,{...input('static'),userStorageMb:1200,projectStorageMb:500},sharedLimits)));
   assert.equal(attempts.filter(result=>result.status==='fulfilled').length,5,'shared storage still atomically enforces five project slots');
   assert.equal(attempts.filter(result=>result.status==='rejected'&&result.reason.message==='Project quota reached').length,1);
   const saved=await first`select storage_mb from projects where user_id=${owner}`;
   assert.ok(saved.every(project=>project.storage_mb===1200),'shared rows describe the common account cap, never equal partitions');
   const {occupiedCapacity}=await import('../src/projectRequestCore.js');
   assert.equal((await occupiedCapacity(first)).project_storage_mb,1200,'physical capacity counts the owner pool once');
  }finally{if(previousStorageMode===undefined)delete process.env.STORAGE_MODE;else process.env.STORAGE_MODE=previousStorageMode;}

 }finally{
  await first.end();await second.end();
  await admin`drop schema if exists ${admin(schema)} cascade`;
  await admin.end();
 }
});
