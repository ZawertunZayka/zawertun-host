import {randomUUID,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import postgres from 'postgres';
import {inspectExistingPool,reconcileQuotaBatch,planOwnerQuota,applyOwnerQuota,rollbackOwnerQuota,type OwnerQuotaInput,planUnallocatedOwnerQuota,applyUnallocatedOwnerQuota,rollbackUnallocatedOwnerQuota,type UnallocatedOwnerQuotaInput} from '../src/accountQuotaReconcile.js';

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

  // No synthetic root manifest for an owner with reservations but no pool.
  const emptyOwner=randomUUID(),emptyApproved=randomUUID(),emptyPending=randomUUID(),emptyHistory=randomUUID();
  await first`insert into users(id) values(${emptyOwner})`;
  await first`insert into project_requests(id,user_id,status,reserved_storage_mb,expires_at) values(${emptyApproved},${emptyOwner},'approved',1200,now()+interval '24 hours'),(${emptyPending},${emptyOwner},'pending',0,null),(${emptyHistory},${emptyOwner},'fulfilled',1200,null)`;
  await first`update project_requests set type='php' where id=${emptyPending}`;
  await first`update project_requests set fulfilled_project_id=${otherProject} where id=${emptyHistory}`;
  const sourceConfig='STORAGE_MODE=account\nUSER_STORAGE_MB=1200\nMAX_PROJECTS=5\n';
  const absenceInput=():UnallocatedOwnerQuotaInput=>{
   const transaction=randomUUID(),sourceConfigSha256=createHash('sha256').update(sourceConfig).digest('hex');
   const sourceAbsenceRaw=JSON.stringify({format:'account-pool-absent-v1',owner:emptyOwner,transaction,sourceConfigSha256,sourceQuotaMb:1200,poolAbsent:true,manifestAbsent:true,bindingsAbsent:true});
   return {transaction,rollbackTransaction:randomUUID(),owner:emptyOwner,sourceQuotaMb:1200,targetQuotaMb:512,sourceConfigSha256,sourceAbsenceRaw,sourceAbsenceSha256:createHash('sha256').update(sourceAbsenceRaw).digest('hex')};
  };
  const unallocatedOriginal=await first`select to_jsonb(r) as row from project_requests r where user_id=${emptyOwner} order by id`;
  const emptyPlan=await planUnallocatedOwnerQuota(first,absenceInput());
  assert.equal(emptyPlan.version,2);assert.deepEqual(emptyPlan.before.projects,[]);
  assert.ok(!JSON.stringify(emptyPlan).includes('never-export-'));
  const emptyResults=await Promise.all([applyUnallocatedOwnerQuota(first,emptyPlan),applyUnallocatedOwnerQuota(second,JSON.parse(JSON.stringify(emptyPlan)))]);
  assert.equal(emptyResults.filter(r=>r.replayed).length,1);
  assert.equal((await first`select reserved_storage_mb from project_requests where id=${emptyApproved}`)[0].reserved_storage_mb,512);
  assert.equal((await first`select reserved_storage_mb from project_requests where id=${emptyHistory}`)[0].reserved_storage_mb,1200);
  const unexpectedProject=randomUUID();
  await first`insert into projects(id,user_id,runtime_uid,status,storage_mb) values(${unexpectedProject},${emptyOwner},23006,'stopped',512)`;
  await rejected(rollbackUnallocatedOwnerQuota(second,emptyPlan));
  await first`delete from projects where id=${unexpectedProject}`;
  assert.deepEqual(await rollbackUnallocatedOwnerQuota(first,emptyPlan),{replayed:false});
  assert.deepEqual(await rollbackUnallocatedOwnerQuota(second,emptyPlan),{replayed:true});
  await rejected(applyUnallocatedOwnerQuota(first,emptyPlan));
  assert.deepEqual(await first`select to_jsonb(r) as row from project_requests r where user_id=${emptyOwner} order by id`,unallocatedOriginal);
  assert.deepEqual((await first`select action from audit_logs where id in (${emptyPlan.input.transaction},${emptyPlan.input.rollbackTransaction}) order by action`).map(r=>r.action),['account_quota_unallocated_apply_v1:'+emptyPlan.hash,'account_quota_unallocated_rollback_v1:'+emptyPlan.hash]);
  assert.throws(()=>applyOwnerQuota(first,emptyPlan as unknown as Parameters<typeof applyOwnerQuota>[1]),/ACCOUNT_QUOTA_RECONCILE_REFUSED/);
  assert.throws(()=>applyUnallocatedOwnerQuota(first,plan as unknown as Parameters<typeof applyUnallocatedOwnerQuota>[1]),/ACCOUNT_QUOTA_RECONCILE_REFUSED/);
  const tamperedEmpty=structuredClone(emptyPlan);tamperedEmpty.hash='0'.repeat(64);await rejected(rollbackUnallocatedOwnerQuota(first,tamperedEmpty));
  for(const field of ['poolAbsent','manifestAbsent','bindingsAbsent','owner','transaction','sourceConfigSha256','sourceQuotaMb','extra'] as const){
   const invalid=absenceInput(),value=JSON.parse(invalid.sourceAbsenceRaw);
   value[field]=['owner','transaction'].includes(field)?randomUUID():field==='sourceConfigSha256'?'0'.repeat(64):field==='sourceQuotaMb'?1199:false;
   invalid.sourceAbsenceRaw=JSON.stringify(value);invalid.sourceAbsenceSha256=createHash('sha256').update(invalid.sourceAbsenceRaw).digest('hex');
   await rejected(planUnallocatedOwnerQuota(first,invalid));
  }
  const duplicateAbsence=absenceInput();duplicateAbsence.sourceAbsenceRaw=duplicateAbsence.sourceAbsenceRaw.replace('"poolAbsent":true','"poolAbsent":false,"poolAbsent":true');duplicateAbsence.sourceAbsenceSha256=createHash('sha256').update(duplicateAbsence.sourceAbsenceRaw).digest('hex');await rejected(planUnallocatedOwnerQuota(first,duplicateAbsence));
  const sameTransactions=absenceInput();sameTransactions.rollbackTransaction=sameTransactions.transaction;await rejected(planUnallocatedOwnerQuota(first,sameTransactions));
  const wrongDigest=absenceInput();wrongDigest.sourceAbsenceSha256='0'.repeat(64);await rejected(planUnallocatedOwnerQuota(first,wrongDigest));
  await first`update project_requests set project_id=${otherProject} where id=${emptyApproved}`;
  await rejected(planUnallocatedOwnerQuota(first,absenceInput()));
  await first`update project_requests set project_id=null where id=${emptyApproved}`;
  const emptyStale=await planUnallocatedOwnerQuota(first,absenceInput());
  await first`update project_requests set updated_at=updated_at+interval '1 microsecond' where id=${emptyApproved}`;
  await rejected(applyUnallocatedOwnerQuota(second,emptyStale));
  await first`update project_requests set updated_at=updated_at-interval '1 microsecond' where id=${emptyApproved}`;
  await first`insert into projects(id,user_id,runtime_uid,status,storage_mb) values(${unexpectedProject},${emptyOwner},23006,'creating',1200)`;
  await rejected(planUnallocatedOwnerQuota(first,absenceInput()));
  await rejected(applyUnallocatedOwnerQuota(second,emptyStale));
  await first`delete from projects where id=${unexpectedProject}`;
  const emptyCollision=await planUnallocatedOwnerQuota(first,absenceInput());
  await first`insert into audit_logs(id,user_id,action) values(${emptyCollision.input.transaction},${emptyOwner},${'account_quota_apply_v1:'+emptyCollision.hash})`;
  await rejected(applyUnallocatedOwnerQuota(second,emptyCollision));
  // The earlier phantom-project test intentionally left a new project.
  await first`delete from projects where id=${extra}`;
  const otherManifest={...rootManifest,owner:other,generation:randomUUID(),projects:{[otherProject]:{uid:23003,state:'ready'}}};
  const raw=JSON.stringify(otherManifest);
  const batch=[
   await planOwnerQuota(first,input()),
   await planOwnerQuota(first,{...input(),owner:other,sourceGeneration:otherManifest.generation,
    sourceManifestRaw:raw,sourceManifestSha256:createHash('sha256').update(raw).digest('hex')}),
   await planUnallocatedOwnerQuota(first,absenceInput()),
  ];
  const configHash=absenceInput().sourceConfigSha256;
  await rejected(reconcileQuotaBatch(first,batch.slice(0,2),configHash,'apply'));
  await rejected(reconcileQuotaBatch(first,batch,'0'.repeat(64),'apply'));
  const lastOwner=batch.map(p=>p.input.owner).sort().at(-1)!;
  await first`update users set disabled=true where id=${lastOwner}`;
  await rejected(reconcileQuotaBatch(first,batch,configHash,'apply'));
  assert.equal((await first`select count(*)::int as n from projects where storage_mb<>1200`)[0].n,0);
  assert.equal((await first`select reserved_storage_mb from project_requests where id=${emptyApproved}`)[0].reserved_storage_mb,1200);
  await first`update users set disabled=false where id=${lastOwner}`;
  const committed=await reconcileQuotaBatch(first,batch,configHash,'apply');
  assert.equal(committed.replayed,0,'the failed batch also rolled back all audit markers');
  const replay=await reconcileQuotaBatch(second,[...batch].reverse(),configHash,'apply');
  assert.equal(replay.replayed,3);
  assert.equal(replay.dbJson,committed.dbJson);
  assert.ok(committed.dbJson&&!committed.dbJson.includes('never-export-'));
  const summary=JSON.parse(committed.dbJson);
  const root={format:'quota-root-inventory-v1',complete:true,owners:batch.map(({input})=>
   'sourceManifestRaw' in input
    ?{owner:input.owner,manifest:{...JSON.parse(input.sourceManifestRaw),quota_mib:512,generation:input.targetGeneration}}
    :{owner:input.owner,absenceRaw:input.sourceAbsenceRaw})};
  const checkBudget=(inventory:unknown,db:string)=>execFileSync('python3',['-c',`
import json,sys
from quota_config_plan import plan_quota_config
from quota_cutover_plan import validate_cutover
config,root,db=json.load(sys.stdin)
plan=plan_quota_config(config.encode(),config.encode())
print(validate_cutover(plan,json.dumps(root).encode(),db.encode()).total_committed_mib)
`],{cwd:fileURLToPath(new URL('../../../scripts/',import.meta.url)),input:JSON.stringify([sourceConfig,inventory,db]),encoding:'utf8'});
  assert.equal(checkBudget(root,committed.dbJson).trim(),'1536','Python cutover counts two allocated owners and one reservation owner');
  assert.equal(summary.format,'quota-db-summaries-v1');
  assert.deepEqual(summary.userIds,[owner,other,emptyOwner].sort());
  assert.equal(summary.owners.find((o:{owner:string})=>o.owner===emptyOwner).approvedReservations[0].reservedStorageMb,512);
  assert.equal((await first`select count(*)::int as n from projects where storage_mb=512`)[0].n,3);
  assert.deepEqual(await reconcileQuotaBatch(second,batch,configHash,'rollback'),{replayed:0,dbJson:null});
  assert.equal((await reconcileQuotaBatch(first,batch,configHash,'rollback')).replayed,3);
  await rejected(reconcileQuotaBatch(first,batch,configHash,'apply'));
  assert.equal((await first`select count(*)::int as n from projects where storage_mb=1200`)[0].n,3);
  assert.deepEqual(await first`select to_jsonb(r) as row from project_requests r where user_id=${emptyOwner} order by id`,unallocatedOriginal);

  // An already-sized pool participates in the inventory and the budget, but
  // is never a mutation target, including after a lost commit response.
  const current={...otherManifest,quota_mib:512};
  const sourceManifestRaw=JSON.stringify(current);
  const pool={owner:other,sourceGeneration:current.generation,sourceManifestRaw,
   sourceManifestSha256:createHash('sha256').update(sourceManifestRaw).digest('hex')};
  await rejected(inspectExistingPool(first,pool));
  await first`update projects set storage_mb=512 where id=${otherProject}`;
  const stable=await inspectExistingPool(first,pool);
  const changes=[await planOwnerQuota(first,input()),await planUnallocatedOwnerQuota(first,absenceInput())];
  const mixed=(direction:'apply'|'rollback')=>reconcileQuotaBatch(second,changes,configHash,direction,[stable]);
  await rejected(reconcileQuotaBatch(first,changes,configHash,'apply',[stable,stable]));
  await rejected(reconcileQuotaBatch(first,batch,configHash,'apply',[stable]));
  await rejected(reconcileQuotaBatch(first,changes,configHash,'apply',[{...stable,hash:'0'.repeat(64)}]));
  await first`update projects set runtime_uid=23004 where id=${otherProject}`;
  await rejected(mixed('apply'));
  await first`update projects set runtime_uid=23003 where id=${otherProject}`;
  const untouched=()=>first`select xmin::text as version,to_jsonb(p) as data from projects p where id=${otherProject}`;
  const originalPool=await untouched();
  const outcome=await mixed('apply');
  assert.ok(outcome.dbJson);
  const repeated=await mixed('apply');
  assert.equal(repeated.replayed,2);
  assert.equal(repeated.dbJson,outcome.dbJson);
  const inventory={...root,owners:[{owner:other,manifest:current},...changes.map(({input})=>
   'sourceManifestRaw' in input
    ?{owner:input.owner,manifest:{...rootManifest,quota_mib:512,generation:input.targetGeneration}}
    :{owner:input.owner,absenceRaw:input.sourceAbsenceRaw})]};
  assert.equal(checkBudget(inventory,outcome.dbJson).trim(),'1536');
  await first`update users set disabled=true where id=${other}`;
  await rejected(mixed('rollback'));
  assert.equal((await first`select count(*)::int as n from projects where storage_mb=512`)[0].n,3);
  await first`update users set disabled=false where id=${other}`;
  assert.equal((await mixed('rollback')).replayed,0);
  assert.equal((await mixed('rollback')).replayed,2);
  assert.deepEqual(await untouched(),originalPool);
 }finally{
  await first.end();await second.end();await admin`drop schema if exists ${admin(schema)} cascade`;await admin.end();
 }
});
