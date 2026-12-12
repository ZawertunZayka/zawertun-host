import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import postgres from 'postgres';
import {planOwnerQuota,applyOwnerQuota,rollbackOwnerQuota,type OwnerQuotaInput} from '../src/accountQuotaReconcile.js';

test('offline owner quota plans use exact CAS, durable replay markers and reversible isolated SQL updates',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true','requires explicitly disposable PostgreSQL');
 const settings={host:process.env.PG_HOST??'127.0.0.1',port:Number(process.env.PG_PORT??5432),username:process.env.PG_USER??'zawertun',database:process.env.PG_DATABASE??'zawertun',password:process.env.PG_PASSWORD,max:4,onnotice:()=>{}};
 const admin=postgres({...settings,max:1}),schema='quota_'+randomUUID().replaceAll('-','');
 const first=postgres({...settings,connection:{search_path:schema}}),second=postgres({...settings,connection:{search_path:schema}});
 const owner=randomUUID(),other=randomUUID(),projects=[randomUUID(),randomUUID()].sort(),otherProject=randomUUID();
 const approved=randomUUID(),historical=randomUUID(),pending=randomUUID();
 const rootManifest={owner,generation:randomUUID(),quota_mib:1200,state:'ready',projects:{[projects[0]]:{uid:23001,state:'ready'},[projects[1]]:{uid:1000,state:'ready'}}};
 const input=():OwnerQuotaInput=>{const raw=JSON.stringify(rootManifest);return {transaction:randomUUID(),rollbackTransaction:randomUUID(),owner,sourceGeneration:rootManifest.generation,targetGeneration:randomUUID(),sourceQuotaMb:1200,targetQuotaMb:512,sourceManifestRaw:raw,sourceManifestSha256:createHash('sha256').update(raw).digest('hex')};};
 const rejected=(promise:Promise<unknown>)=>assert.rejects(promise,/ACCOUNT_QUOTA_RECONCILE_REFUSED/);
 try{
  await admin`create schema ${admin(schema)}`;
  await first.unsafe(`CREATE TABLE users(id uuid PRIMARY KEY,max_projects integer NOT NULL DEFAULT 5,role text NOT NULL DEFAULT 'user',disabled boolean NOT NULL DEFAULT false,banned boolean NOT NULL DEFAULT false,banned_until timestamptz,password_hash text DEFAULT 'never-export-password',email text DEFAULT 'never-export-email');
CREATE TABLE projects(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),runtime_uid integer,status text NOT NULL,storage_mb integer NOT NULL,runtime text NOT NULL DEFAULT 'static',execution_mode text NOT NULL DEFAULT 'static',slug text NOT NULL DEFAULT 'unchanged-domain',sftp_port integer DEFAULT 22000);
CREATE TABLE project_requests(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),type text NOT NULL DEFAULT 'static',status text NOT NULL,reserved_storage_mb integer NOT NULL,expires_at timestamptz,updated_at timestamptz NOT NULL DEFAULT '2026-01-01T00:00:00.123456Z',project_id uuid,fulfilled_project_id uuid,user_comment text NOT NULL DEFAULT 'never-export-private-comment');
CREATE TABLE audit_logs(id uuid PRIMARY KEY,user_id uuid REFERENCES users(id),action text NOT NULL,created_at timestamptz DEFAULT now());`);
  await first`insert into users(id) values(${owner}),(${other})`;
  await first`insert into projects(id,user_id,runtime_uid,status,storage_mb) values(${projects[0]},${owner},23001,'running',1200),(${projects[1]},${owner},null,'stopped',1200),(${otherProject},${other},23003,'running',1200)`;
  await first`insert into project_requests(id,user_id,status,reserved_storage_mb,expires_at) values(${approved},${owner},'approved',1200,now()+interval '24 hours'),(${historical},${owner},'fulfilled',1200,null),(${pending},${owner},'pending',0,null)`;
  await first`update project_requests set type='php' where id=${pending}`;
  await first`update project_requests set fulfilled_project_id=${projects[0]} where id=${historical}`;
  for(const status of ['rejected','cancelled','expired'])await first`insert into project_requests(id,user_id,status,reserved_storage_mb) values(${randomUUID()},${owner},${status},1200)`;
  const original=await first`select to_jsonb(p) as row from projects p order by id`;
  const originalRequests=await first`select to_jsonb(r) as row from project_requests r order by id`;
  const plan=await planOwnerQuota(first,input());
  assert.equal(plan.version,1);assert.equal(plan.hash.length,64);
  const serialized=JSON.stringify(plan);
  assert.ok(!serialized.includes('never-export-'),'plan contains no auth secrets or request prose');
  assert.ok(serialized.includes('.123456'),'microsecond CAS timestamps remain exact');
  const results=await Promise.all([applyOwnerQuota(first,plan),applyOwnerQuota(second,plan)]);
  assert.equal(results.filter(r=>r.replayed).length,1,'lost acknowledgement replays the same SQL commit');
  assert.deepEqual(await applyOwnerQuota(second,JSON.parse(serialized)),{replayed:true});
  assert.deepEqual((await first`select storage_mb from projects where user_id=${owner}`).map(r=>r.storage_mb),[512,512]);
  assert.equal((await first`select storage_mb from projects where id=${otherProject}`)[0].storage_mb,1200);
  assert.equal((await first`select reserved_storage_mb from project_requests where id=${approved}`)[0].reserved_storage_mb,512);
  assert.equal((await first`select reserved_storage_mb from project_requests where id=${historical}`)[0].reserved_storage_mb,1200);
  assert.equal((await first`select count(*)::int as count from audit_logs`)[0].count,1);
  await first`update project_requests set updated_at=updated_at+interval '1 microsecond' where id=${approved}`;
  await rejected(rollbackOwnerQuota(second,plan));
  await first`update project_requests set updated_at=updated_at-interval '1 microsecond' where id=${approved}`;
  assert.deepEqual(await rollbackOwnerQuota(second,plan),{replayed:false});
  assert.deepEqual(await rollbackOwnerQuota(first,plan),{replayed:true});
  await rejected(applyOwnerQuota(second,plan));
  assert.deepEqual(await first`select to_jsonb(p) as row from projects p order by id`,original,'all nonquota project metadata and other owner remain unchanged');
  assert.deepEqual(await first`select to_jsonb(r) as row from project_requests r order by id`,originalRequests,'terminal history, expiry, project links and request prose remain unchanged');
  assert.equal((await first`select count(*)::int as count from audit_logs`)[0].count,2,'audit history is append-only');

  const collision=await planOwnerQuota(first,input());
  await first`insert into audit_logs(id,user_id,action) values(${collision.input.transaction},${owner},'unrelated-action')`;
  await rejected(applyOwnerQuota(second,collision));
  const badHash=structuredClone(collision);badHash.hash='0'.repeat(64);await rejected(applyOwnerQuota(first,badHash));
  const badManifest=input();badManifest.sourceManifestSha256='0'.repeat(64);await rejected(planOwnerQuota(first,badManifest));
  const ambiguous=input();ambiguous.sourceManifestRaw=ambiguous.sourceManifestRaw.replace('\"owner\":', '\"owner\":\"'+other+'\",\"owner\":');ambiguous.sourceManifestSha256=createHash('sha256').update(ambiguous.sourceManifestRaw).digest('hex');await rejected(planOwnerQuota(first,ambiguous));
  for(const status of ['ready','running','sleeping','stopped','suspended']){
   await first`update projects set status=${status} where id=${projects[0]}`;
   await planOwnerQuota(first,input());
  }
  for(const status of ['creating','deleting','error','provision_failed','starting','stopping']){
   await first`update projects set status=${status} where id=${projects[0]}`;
   await rejected(planOwnerQuota(first,input()));
  }
  await first`update projects set status='running' where id=${projects[0]}`;
  await first`update projects set storage_mb=1199 where id=${projects[0]}`;await rejected(planOwnerQuota(first,input()));
  await first`update projects set storage_mb=1200 where id=${projects[0]}`;
  await first`update projects set runtime_uid=23002 where id=${projects[0]}`;await rejected(planOwnerQuota(first,input()));
  await first`update projects set runtime_uid=23001 where id=${projects[0]}`;
  await first`update project_requests set reserved_storage_mb=1 where id=${pending}`;await rejected(planOwnerQuota(first,input()));
  await first`update project_requests set reserved_storage_mb=0 where id=${pending}`;

  for(const change of ['quota','status','request','missing'] as const){
   const stale=await planOwnerQuota(first,input());
   if(change==='quota')await first`update projects set storage_mb=1199 where id=${projects[0]}`;
   if(change==='status')await first`update projects set status='sleeping' where id=${projects[0]}`;
   if(change==='request')await first`update project_requests set status='cancelled' where id=${pending}`;
   if(change==='missing')await first`delete from projects where id=${projects[0]}`;
   await rejected(applyOwnerQuota(second,stale));
   if(change==='missing')await first`insert into projects(id,user_id,runtime_uid,status,storage_mb) values(${projects[0]},${owner},23001,'running',1200)`;
   else await first`update projects set storage_mb=1200,status='running' where id=${projects[0]}`;
   await first`update project_requests set status='pending' where id=${pending}`;
  }
  const stale=await planOwnerQuota(first,input()),extra=randomUUID();
  let blocked:Promise<unknown>|undefined;
  await first.begin(async tx=>{
   await tx`select pg_advisory_xact_lock(1539869220)`;
   blocked=applyOwnerQuota(second,stale); // The other pool must wait for this admission writer.
   const observed=rejected(blocked);blocked=observed;
   await tx`insert into projects(id,user_id,runtime_uid,status,storage_mb) values(${extra},${owner},23005,'stopped',1200)`;
  });
  await blocked;
  assert.equal((await first`select storage_mb from projects where id=${projects[0]}`)[0].storage_mb,1200,'stale full-set CAS does not partially update quotas');
 }finally{
  await first.end();await second.end();await admin`drop schema if exists ${admin(schema)} cascade`;await admin.end();
 }
});
