/** Invoked only by the hosted ext4 test with a private socket and fresh cluster. */
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import postgres from 'postgres';
import {planOwnerQuota,reconcileQuotaBatch,verifyQuotaBatch} from '../src/accountQuotaReconcile.js';
import {quotaSchema} from './quotaFixture.js';

const [phase,dir]=process.argv.slice(2);
assert.equal(process.env.ZAWERTUN_DISPOSABLE_SHARED_STORAGE_TEST,'1');
assert.match(dir,/^\/tmp\/zh-quota-[a-zA-Z0-9_-]+$/);
assert.ok(process.getuid?.()!==0);
const args=JSON.parse(readFileSync(0,'utf8'));
const sql=postgres({path:dir+'/.s.PGSQL.5432',database:'postgres',username:'quota_lab',max:1});
try{
 if(phase==='apply'||phase==='abort'){
  const {intent,raw,config}=args;
  const manifest=JSON.parse(raw);
  assert.equal(manifest.owner,intent.owner);
  await sql.unsafe(quotaSchema);
  await sql`insert into users(id) values(${intent.owner})`;
  for(const [id,binding] of Object.entries<{uid:number}>(manifest.projects)){
   await sql`insert into projects(id,user_id,runtime_uid,status,storage_mb)
    values(${id},${intent.owner},${binding.uid},'stopped',1200)`;
  }
  const prepared=spawnSync(process.execPath,['--import','tsx','src/quotaMaintenance.ts','prepare',args.checksum],
   {input:args.inputs,encoding:'utf8',timeout:10000,env:{...process.env,PGHOST:dir,PGDATABASE:'postgres',PGUSER:'quota_lab'}});
  assert.equal(prepared.status,0,'Storage journal SQL preparation failed');
  const saved=JSON.parse(prepared.stdout);
  assert.equal(saved.batch,args.batch);
  assert.equal(saved.sourceConfigSha256,config);
  assert.deepEqual(saved.existing,[]);
  assert.equal(saved.plans.length,1);
  const plan=saved.plans[0];
  assert.deepEqual(plan,await planOwnerQuota(sql,{
   transaction:intent.transaction,rollbackTransaction:plan.input.rollbackTransaction,owner:intent.owner,
   sourceGeneration:intent.old_generation,targetGeneration:intent.new_generation,
   sourceQuotaMb:intent.source_mib,targetQuotaMb:intent.target_mib,
   sourceManifestRaw:raw,sourceManifestSha256:intent.source_manifest_sha256,
  }));
  process.stderr.write('quota_storage_sql_handoff=true original_manifest_matched=true\n');
  if(phase==='abort'){
   const digest=createHash('sha256').update(prepared.stdout).digest('hex');
   const source=spawnSync(process.execPath,['--import','tsx','src/quotaMaintenance.ts','verify-source',digest],
    {input:prepared.stdout,encoding:'utf8',timeout:10000,env:{...process.env,PGHOST:dir,PGDATABASE:'postgres',PGUSER:'quota_lab'}});
   assert.equal(source.status,0,'Pre-commit source verification failed');
   assert.match(source.stdout,/^[0-9a-f]{64}$/);
   assert.equal((await sql`select id from audit_logs`).length,0);
   process.stdout.write(JSON.stringify({prepared:prepared.stdout,source:source.stdout}));
  }else{
   const result=await reconcileQuotaBatch(sql,[plan],config,'apply');
   assert.equal(result.replayed,0);
   assert.ok(result.dbJson);
   const proof=await verifyQuotaBatch(sql,[plan],config,'apply',args.batch,result.dbJson);
   process.stdout.write(JSON.stringify({config,plan,prepared:prepared.stdout,db:result.dbJson,proof,batch:args.batch}));
  }
 }else{
  assert.equal(phase,'rollback');
  const {plan,config,db}=args;
  const replay=await reconcileQuotaBatch(sql,[plan],config,'apply');
  assert.deepEqual(replay,{dbJson:db,replayed:1});
  assert.equal((await reconcileQuotaBatch(sql,[plan],config,'rollback')).replayed,0);
  assert.equal((await reconcileQuotaBatch(sql,[plan],config,'rollback')).replayed,1);
  const rows=await sql`select id,storage_mb from projects order by id`;
  assert.equal(rows.length,2);
  assert.ok(rows.every(row=>row.storage_mb===1200));
  const proof=await verifyQuotaBatch(sql,[plan],config,'rollback',args.batch,db);
  await exerciseCommand(plan,config);
  process.stdout.write(proof);
 }
}finally{
 await sql.end();
}

async function exerciseCommand(original:Awaited<ReturnType<typeof planOwnerQuota>>,config:string){
 const plan=await planOwnerQuota(sql,{...original.input,transaction:randomUUID(),rollbackTransaction:randomUUID()});
 const batch=randomUUID();
 let input=JSON.stringify({format:'quota-inputs-v1',batch,database:'postgres',
  sourceConfigSha256:config,plans:[plan.input],existing:[]});
 const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
 function run(action:string,summary?:string,fail=false,digest=sha(input)){
  const result=spawnSync(process.execPath,['--import','tsx','src/quotaMaintenance.ts',action,digest,
   ...(summary?[summary]:[])],{input,encoding:'utf8',timeout:10000,
   env:{...process.env,PGHOST:dir,PGDATABASE:'postgres',PGUSER:'quota_lab'}});
  assert.equal(result.status,fail?1:0,'Unexpected quota command outcome');
  if(fail){
   assert.equal(result.stdout,'');
   assert.match(result.stderr,/^Quota operation failed or outcome unknown\.[^\n]+\n$/);
  }else assert.equal(result.stderr,'');
  return result.stdout;
 }
 input=run('prepare');
 assert.deepEqual(JSON.parse(input).plans,[plan]);
 assert.equal(run('verify-source'),sha(['quota-source-v1',batch,config,sha(input)].join('\n')));
 const bogus='0'.repeat(64);
 run('verify-source',undefined,true,bogus);
 run('apply',undefined,true,bogus);
 run('verify-apply',bogus,true);
 assert.equal((await sql`select id from audit_logs where id=${plan.input.transaction}`).length,0);
 run('apply'); // Discard the first result and recover the same summary on retry.
 run('verify-source',undefined,true);
 const db=run('apply');
 const digest=sha(db);
 assert.equal(run('verify-apply',digest),await verifyQuotaBatch(sql,[plan],config,'apply',batch,db));
 run('rollback',bogus,true);
 assert.equal((await sql`select id from audit_logs where id=${plan.input.rollbackTransaction}`).length,0);
 assert.ok((await sql`select storage_mb from projects`).every(row=>row.storage_mb===512));
 assert.equal(run('rollback',digest),'rolled_back');
 assert.equal(run('rollback',digest),'rolled_back');
 assert.equal(run('verify-rollback',digest),await verifyQuotaBatch(sql,[plan],config,'rollback',batch,db));
 run('verify-source',undefined,true);
 run('apply',undefined,true);
 assert.ok((await sql`select storage_mb from projects`).every(row=>row.storage_mb===1200));
 process.stderr.write('quota_sql_cli=true lost_result_replayed=true incorrect_rollback_digest_refused=true\n');
}
