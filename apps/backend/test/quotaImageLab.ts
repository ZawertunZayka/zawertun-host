/** Invoked only by the hosted ext4 test with a private socket and fresh cluster. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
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
 if(phase==='apply'){
  const {intent,raw,config}=args;
  const manifest=JSON.parse(raw);
  assert.equal(manifest.owner,intent.owner);
  await sql.unsafe(quotaSchema);
  await sql`insert into users(id) values(${intent.owner})`;
  for(const [id,binding] of Object.entries<{uid:number}>(manifest.projects)){
   await sql`insert into projects(id,user_id,runtime_uid,status,storage_mb)
    values(${id},${intent.owner},${binding.uid},'stopped',1200)`;
  }
  const plan=await planOwnerQuota(sql,{
   transaction:intent.transaction,rollbackTransaction:randomUUID(),owner:intent.owner,
   sourceGeneration:intent.old_generation,targetGeneration:intent.new_generation,
   sourceQuotaMb:intent.source_mib,targetQuotaMb:intent.target_mib,
   sourceManifestRaw:raw,sourceManifestSha256:intent.source_manifest_sha256,
  });
  const result=await reconcileQuotaBatch(sql,[plan],config,'apply');
  assert.equal(result.replayed,0);
  assert.ok(result.dbJson);
  const proof=await verifyQuotaBatch(sql,[plan],config,'apply',args.batch,result.dbJson);
  process.stdout.write(JSON.stringify({config,plan,db:result.dbJson,proof,batch:args.batch}));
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
  process.stdout.write(await verifyQuotaBatch(sql,[plan],config,'rollback',args.batch,db));
 }
}finally{
 await sql.end();
}
