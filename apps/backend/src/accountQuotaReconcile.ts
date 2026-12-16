/** Offline PostgreSQL reconciliation only. Caller protects the external plan,
 * establishes quiescence and attests filesystem/configuration separately.
 * This module never clears the storage fence or imports application config. */
import {createHash} from 'node:crypto';
import type {Sql,TransactionSql} from 'postgres';

const capacityLock=1539869220;
const maxBytes=8*1024*1024;
const stableStatuses=new Set(['ready','running','sleeping','stopped','suspended']);
type Row=Record<string,unknown>;
type Snapshot={user:Row;projects:Row[];requests:Row[]};
export type OwnerQuotaInput={transaction:string;rollbackTransaction:string;owner:string;sourceGeneration:string;targetGeneration:string;sourceQuotaMb:number;targetQuotaMb:number;sourceManifestSha256:string;sourceManifestRaw:string};
export type OwnerQuotaPlan={version:1;input:OwnerQuotaInput;before:Snapshot;after:Snapshot;hash:string};
/** Absence is an external root/offline attestation, never inferred from SQL.
 * Caller must re-attest it at apply/rollback while all writers remain stopped. */
export type UnallocatedOwnerQuotaInput={transaction:string;rollbackTransaction:string;owner:string;sourceQuotaMb:number;targetQuotaMb:number;sourceConfigSha256:string;sourceAbsenceSha256:string;sourceAbsenceRaw:string};
export type UnallocatedOwnerQuotaPlan={version:2;input:UnallocatedOwnerQuotaInput;before:Snapshot;after:Snapshot;hash:string};
type QuotaInput=OwnerQuotaInput|UnallocatedOwnerQuotaInput;
type QuotaPlan=OwnerQuotaPlan|UnallocatedOwnerQuotaPlan;
function unallocated(input:QuotaInput):input is UnallocatedOwnerQuotaInput{return Object.hasOwn(input,'sourceAbsenceRaw');}
function refuse():never{throw new Error('ACCOUNT_QUOTA_RECONCILE_REFUSED');}
function uuid(value:unknown):value is string{return typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)&&value!=='00000000-0000-0000-0000-000000000000';}
function keys(value:unknown,names:string[]):value is Row{return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===names.sort().join(',');}
function canonical(value:unknown):string{
 if(value===null||typeof value==='string'||typeof value==='boolean')return JSON.stringify(value);
 if(typeof value==='number'&&Number.isSafeInteger(value))return String(value);
 if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
 if(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype)return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical((value as Row)[key])).join(',')+'}';
 return refuse();
}
function hash(value:string){return createHash('sha256').update(value).digest('hex');}
function bounded(value:unknown){const text=canonical(value);if(Buffer.byteLength(text)>maxBytes)refuse();return text;}
function equal(left:unknown,right:unknown){return bounded(left)===bounded(right);}
type ExistingPool=Pick<OwnerQuotaInput,'owner'|'sourceGeneration'|'sourceManifestSha256'|'sourceManifestRaw'>;
export type ExistingPoolSnapshot={pool:ExistingPool;before:Snapshot;hash:string};
function parseManifest(input:OwnerQuotaInput):Row{
 if(!keys(input,['transaction','rollbackTransaction','owner','sourceGeneration','targetGeneration','sourceQuotaMb','targetQuotaMb','sourceManifestSha256','sourceManifestRaw'])||![input.transaction,input.rollbackTransaction,input.owner,input.sourceGeneration,input.targetGeneration].every(uuid)||input.transaction===input.rollbackTransaction||input.sourceGeneration===input.targetGeneration)refuse();
 if(!Number.isSafeInteger(input.sourceQuotaMb)||!Number.isSafeInteger(input.targetQuotaMb)||input.targetQuotaMb<64||input.sourceQuotaMb>122880||input.targetQuotaMb>=input.sourceQuotaMb)refuse();
 return bindingsFromManifest(input);
}
function bindingsFromManifest(input:ExistingPool & {sourceQuotaMb:number}):Row{
 if(typeof input.sourceManifestRaw!=='string'||Buffer.byteLength(input.sourceManifestRaw)>65536||!/^[a-f0-9]{64}$/.test(input.sourceManifestSha256)||hash(input.sourceManifestRaw)!==input.sourceManifestSha256)refuse();
 let value:unknown;try{value=JSON.parse(input.sourceManifestRaw);}catch{return refuse();}
 // Root storage emits compact JSON. Requiring that representation also rejects
 // duplicate fields/escaped aliases without accepting an ambiguous source.
 if(JSON.stringify(value)!==input.sourceManifestRaw||!keys(value,['owner','generation','quota_mib','state','projects']))refuse();
 if(value.owner!==input.owner||value.generation!==input.sourceGeneration||value.quota_mib!==input.sourceQuotaMb||value.state!=='ready'||!value.projects||typeof value.projects!=='object'||Array.isArray(value.projects))refuse();
 const bindings=value.projects as Row;
 if(Object.keys(bindings).length>100)refuse();
 for(const [id,binding] of Object.entries(bindings))if(!uuid(id)||!keys(binding,['uid','state'])||binding.state!=='ready'||!Number.isSafeInteger(binding.uid)||!(binding.uid===1000||Number(binding.uid)>=20000&&Number(binding.uid)<=89999))refuse();
 return bindings;
}
function parseAbsence(input:UnallocatedOwnerQuotaInput):Row{
 if(!keys(input,['transaction','rollbackTransaction','owner','sourceQuotaMb','targetQuotaMb','sourceConfigSha256','sourceAbsenceSha256','sourceAbsenceRaw'])||![input.transaction,input.rollbackTransaction,input.owner].every(uuid)||input.transaction===input.rollbackTransaction)refuse();
 if(!Number.isSafeInteger(input.sourceQuotaMb)||!Number.isSafeInteger(input.targetQuotaMb)||input.targetQuotaMb<64||input.sourceQuotaMb>4096||input.targetQuotaMb>=input.sourceQuotaMb)refuse();
 if(!/^[a-f0-9]{64}$/.test(input.sourceConfigSha256)||!/^[a-f0-9]{64}$/.test(input.sourceAbsenceSha256)||typeof input.sourceAbsenceRaw!=='string'||Buffer.byteLength(input.sourceAbsenceRaw)>4096||hash(input.sourceAbsenceRaw)!==input.sourceAbsenceSha256)refuse();
 let value:unknown;try{value=JSON.parse(input.sourceAbsenceRaw);}catch{return refuse();}
 if(JSON.stringify(value)!==input.sourceAbsenceRaw||!keys(value,['format','owner','transaction','sourceConfigSha256','sourceQuotaMb','poolAbsent','manifestAbsent','bindingsAbsent']))refuse();
 if(value.format!=='account-pool-absent-v1'||value.owner!==input.owner||value.transaction!==input.transaction||value.sourceConfigSha256!==input.sourceConfigSha256||value.sourceQuotaMb!==input.sourceQuotaMb||value.poolAbsent!==true||value.manifestAbsent!==true||value.bindingsAbsent!==true)refuse();
 return {};
}
function expected(input:QuotaInput,before:Snapshot):Snapshot{
 const absent=unallocated(input),bindings=absent?parseAbsence(input):parseManifest(input);
 return checkSnapshot(input,before,bindings,absent);
}
function checkSnapshot(input:Pick<QuotaInput,'owner'|'sourceQuotaMb'|'targetQuotaMb'>,before:Snapshot,bindings:Row,absent:boolean):Snapshot{
 if(!keys(before,['user','projects','requests'])||!keys(before.user,['id','max_projects','role','disabled','banned','banned_until'])||before.user.id!==input.owner||!Array.isArray(before.projects)||!Array.isArray(before.requests)||before.projects.length>100||before.requests.length>1000)refuse();
 if(!equal(before.projects.map(p=>p.id),Object.keys(bindings).sort()))refuse();
 for(const project of before.projects){
  const binding=bindings[String(project.id)] as Row;
  if(!keys(project,['id','user_id','runtime_uid','status','storage_mb','runtime','execution_mode'])||project.user_id!==input.owner||project.storage_mb!==input.sourceQuotaMb||!stableStatuses.has(String(project.status))||(project.runtime_uid??1000)!==binding.uid)refuse();
 }
 const requestIds=new Set();
 for(const request of before.requests){
  if(!keys(request,['id','user_id','type','status','reserved_storage_mb','expires_at','updated_at','project_id','fulfilled_project_id'])||!uuid(request.id)||requestIds.has(request.id)||request.user_id!==input.owner)refuse();requestIds.add(request.id);
  if(!['pending','waiting','approved','rejected','cancelled','expired','fulfilled'].includes(String(request.status)))refuse();
  if(!Number.isSafeInteger(request.reserved_storage_mb)||Number(request.reserved_storage_mb)<0||Number(request.reserved_storage_mb)>4096)refuse();
  if(request.status==='approved'&&(request.reserved_storage_mb!==input.sourceQuotaMb||!request.expires_at||input.targetQuotaMb>4096))refuse();
  if(absent&&['pending','waiting','approved'].includes(String(request.status))&&(request.project_id!==null||request.fulfilled_project_id!==null))refuse();
  if(['pending','waiting'].includes(String(request.status))&&request.reserved_storage_mb!==0)refuse();
 }
 return {user:before.user,projects:before.projects.map(p=>({...p,storage_mb:input.targetQuotaMb})),requests:before.requests.map(r=>r.status==='approved'?{...r,reserved_storage_mb:input.targetQuotaMb}:r)};
}
function validate(plan:QuotaPlan){
 if(!keys(plan,['version','input','before','after','hash'])||![1,2].includes(plan.version)||typeof plan.hash!=='string'||!plan.input||typeof plan.input!=='object'||(plan.version===2)!==unallocated(plan.input))refuse();
 const after=expected(plan.input,plan.before);
 if(!equal(after,plan.after)||hash(bounded({version:plan.version,input:plan.input,before:plan.before,after:plan.after}))!==plan.hash)refuse();
}
async function locked(tx:TransactionSql,owner:string):Promise<Snapshot>{
 await tx`set local lock_timeout='3s'`;await tx`set local statement_timeout='5s'`;
 await tx`select pg_advisory_xact_lock(${capacityLock})`;
 const users=await tx`select id,max_projects,role,disabled,banned,banned_until from users where id=${owner} for update`;
 if(users.length!==1)refuse();
 // JSONB keeps timestamps as exact PostgreSQL strings, rather than truncating
 // microseconds through JavaScript Date conversions.
 const projects=await tx`select jsonb_build_object('id',id,'user_id',user_id,'runtime_uid',runtime_uid,'status',status,'storage_mb',storage_mb,'runtime',runtime,'execution_mode',execution_mode) as row from projects p where user_id=${owner} order by id limit 101 for update`;
 const requests=await tx`select jsonb_build_object('id',id,'user_id',user_id,'type',type,'status',status,'reserved_storage_mb',reserved_storage_mb,'expires_at',expires_at,'updated_at',updated_at,'project_id',project_id,'fulfilled_project_id',fulfilled_project_id) as row from project_requests r where user_id=${owner} order by id limit 1001 for update`;
 if(projects.length>100||requests.length>1000)refuse();
 const [user]=await tx`select jsonb_build_object('id',id,'max_projects',max_projects,'role',role,'disabled',disabled,'banned',banned,'banned_until',banned_until) as row from users where id=${owner}`;
 return {user:user.row as Row,projects:projects.map(p=>p.row as Row),requests:requests.map(r=>r.row as Row)};
}
export async function planOwnerQuota(connection:Sql,input:OwnerQuotaInput):Promise<OwnerQuotaPlan>{
 parseManifest(input);
 return connection.begin(async tx=>{
  const before=await locked(tx,input.owner),after=expected(input,before);
  const body={version:1 as const,input,before,after};
  return {...body,hash:hash(bounded(body))};
 });
}
export async function planUnallocatedOwnerQuota(connection:Sql,input:UnallocatedOwnerQuotaInput):Promise<UnallocatedOwnerQuotaPlan>{
 parseAbsence(input);
 return connection.begin(async tx=>{
  const before=await locked(tx,input.owner),after=expected(input,before);
  const body={version:2 as const,input,before,after};
  return {...body,hash:hash(bounded(body))};
 });
}
async function marker(tx:TransactionSql,id:string,owner:string,action:string){
 const rows=await tx`select user_id,action from audit_logs where id=${id}`;
 if(rows.length&& (rows[0].user_id!==owner||rows[0].action!==action))refuse();
 return rows.length===1;
}
async function reconcileLocked(tx:TransactionSql,plan:QuotaPlan,rollback:boolean,checkOnly=false){
  const current=await locked(tx,plan.input.owner);
  const prefix=plan.version===1?'account_quota_':'account_quota_unallocated_';
  const applyAction=prefix+'apply_v1:'+plan.hash,rollbackAction=prefix+'rollback_v1:'+plan.hash;
  const applied=await marker(tx,plan.input.transaction,plan.input.owner,applyAction);
  const reverted=await marker(tx,plan.input.rollbackTransaction,plan.input.owner,rollbackAction);
  if(!rollback&&reverted||rollback&&!applied)refuse();
  const replay=rollback?reverted:applied;
  const from=rollback?plan.after:plan.before,to=rollback?plan.before:plan.after;
  if(!equal(current,replay?to:from))refuse();
  if(replay)return {replayed:true};
  if(checkOnly)refuse();
  for(const project of to.projects)await tx`update projects set storage_mb=${Number(project.storage_mb)} where id=${String(project.id)} and user_id=${plan.input.owner}`;
  for(const request of to.requests)if(request.status==='approved')await tx`update project_requests set reserved_storage_mb=${Number(request.reserved_storage_mb)} where id=${String(request.id)} and user_id=${plan.input.owner}`;
  await tx`insert into audit_logs(id,user_id,action) values(${rollback?plan.input.rollbackTransaction:plan.input.transaction},${plan.input.owner},${rollback?rollbackAction:applyAction})`;
  if(!equal(await locked(tx,plan.input.owner),to))refuse();
  return {replayed:false};
}
async function reconcile(connection:Sql,plan:QuotaPlan,rollback:boolean){
 validate(plan);
 return connection.begin(tx=>reconcileLocked(tx,plan,rollback));
}
export function applyOwnerQuota(connection:Sql,plan:OwnerQuotaPlan){if(plan.version!==1)refuse();return reconcile(connection,plan,false);}
export function rollbackOwnerQuota(connection:Sql,plan:OwnerQuotaPlan){if(plan.version!==1)refuse();return reconcile(connection,plan,true);}
export function applyUnallocatedOwnerQuota(connection:Sql,plan:UnallocatedOwnerQuotaPlan){if(plan.version!==2)refuse();return reconcile(connection,plan,false);}
export function rollbackUnallocatedOwnerQuota(connection:Sql,plan:UnallocatedOwnerQuotaPlan){if(plan.version!==2)refuse();return reconcile(connection,plan,true);}

function existingBindings(pool:ExistingPool){
 if(!keys(pool,['owner','sourceGeneration','sourceManifestRaw','sourceManifestSha256'])||
    !uuid(pool.owner)||!uuid(pool.sourceGeneration))refuse();
 return bindingsFromManifest({...pool,sourceQuotaMb:512});
}
function existingSnapshot(pool:ExistingPool,before:Snapshot):ExistingPoolSnapshot{
 const after=checkSnapshot({owner:pool.owner,sourceQuotaMb:512,targetQuotaMb:512},before,existingBindings(pool),false);
 if(!equal(before,after))refuse();
 return {pool,before,hash:hash(bounded({pool,before}))};
}
// Read-only evidence for allocated owners already on the target quota.
// No transaction ID is minted and neither direction writes their rows.
export async function inspectExistingPool(connection:Sql,input:ExistingPool):Promise<ExistingPoolSnapshot>{
 const pool=structuredClone(input);
 existingBindings(pool);
 return connection.begin(async tx=>existingSnapshot(pool,await locked(tx,pool.owner)));
}

/** Offline shrink with optional already-sized pools. Keep the original plans and committed JSON in
 * protected storage. Return only after COMMIT, including on lost-ACK replay.
 * No disk operations or service calls are permitted inside the transaction. */
export async function reconcileQuotaBatch(
 connection:Sql, supplied:QuotaPlan[], sourceConfigSha256:string, direction:'apply'|'rollback',
 existing:ExistingPoolSnapshot[]=[],
){
 return processBatch(connection,supplied,sourceConfigSha256,direction,existing,false);
}

/** Under the same exclusive maintenance window, verify a completed transaction.
 * Missing audit markers refuse the check before any project or request updates.
 * This checksum correlates evidence, it does not authenticate its producer. */
export async function verifyQuotaBatch(
 connection:Sql, supplied:QuotaPlan[], sourceConfigSha256:string, direction:'apply'|'rollback',
 batchId:string, originalDbJson:string, existing:ExistingPoolSnapshot[]=[],
){
 if(!uuid(batchId)||typeof originalDbJson!=='string'||Buffer.byteLength(originalDbJson)>maxBytes)refuse();
 const checked=await processBatch(connection,supplied,sourceConfigSha256,direction,existing,true);
 if(checked.dbJson!==originalDbJson)refuse();
 return hash(['quota-verified-v1',batchId,direction,sourceConfigSha256,hash(originalDbJson)].join('\n'));
}

/** Capture owner snapshots, then recheck the complete preimage under the batch locks. */
export async function prepareQuotaMaintenance(
 connection:Sql, inputs:QuotaInput[], pools:ExistingPool[], sourceConfigSha256:string, batchId:string,
){
 if(!uuid(batchId)||!Array.isArray(inputs)||!Array.isArray(pools)||!inputs.length||inputs.length+pools.length>512)refuse();
 const plans:QuotaPlan[]=[],existing:ExistingPoolSnapshot[]=[];
 for(const input of inputs){
  plans.push(unallocated(input)?await planUnallocatedOwnerQuota(connection,input):await planOwnerQuota(connection,input));
 }
 for(const pool of pools)existing.push(await inspectExistingPool(connection,pool));
 await verifyQuotaSource(connection,plans,existing,sourceConfigSha256,batchId);
 return {plans,existing};
}

/** A pre-commit abort must fail even after a successful SQL rollback. */
export async function verifyQuotaSource(
 connection:Sql, plans:QuotaPlan[], existing:ExistingPoolSnapshot[], sourceConfigSha256:string, batchId:string,
){
 if(!uuid(batchId))refuse();
 await processBatch(connection,plans,sourceConfigSha256,'apply',existing,true,undefined,true);
}

/** Maintenance CLI. Compare the saved summary inside the transaction so a
 * mismatched rollback cannot commit. Verification never creates audit rows. */
export async function executeQuotaMaintenance(
 connection:Sql, supplied:QuotaPlan[], existing:ExistingPoolSnapshot[], sourceConfigSha256:string,
 batchId:string, action:'apply'|'verify-apply'|'rollback'|'verify-rollback', summarySha256?:string,
){
 if(!uuid(batchId)||!['apply','verify-apply','rollback','verify-rollback'].includes(action))refuse();
 if(action==='apply'){
  if(summarySha256!==undefined)refuse();
  const result=await reconcileQuotaBatch(connection,supplied,sourceConfigSha256,'apply',existing);
  if(!result.dbJson)refuse();
  return result.dbJson;
 }
 if(typeof summarySha256!=='string'||!/^[a-f0-9]{64}$/.test(summarySha256))refuse();
 const direction=action==='verify-apply'?'apply':'rollback';
 await processBatch(connection,supplied,sourceConfigSha256,direction,existing,action!=='rollback',summarySha256);
 if(action==='rollback')return 'rolled_back';
 return hash(['quota-verified-v1',batchId,direction,sourceConfigSha256,summarySha256].join('\n'));
}

async function processBatch(
 connection:Sql, supplied:QuotaPlan[], sourceConfigSha256:string, direction:'apply'|'rollback',
 existing:ExistingPoolSnapshot[], checkOnly:boolean, expectedSummary?:string, preparing=false,
){
 if(!Array.isArray(supplied)||supplied.length<1||!Array.isArray(existing)||supplied.length+existing.length>512||
    typeof sourceConfigSha256!=='string'||!/^[a-f0-9]{64}$/.test(sourceConfigSha256)||
    !['apply','rollback'].includes(direction))refuse();
 const plans=structuredClone(supplied);
 const transactions=new Set<string>(),owners=new Map<string,QuotaPlan>();
 let reservedOwners=0;
 for(const plan of plans){
  validate(plan);
  const input=plan.input;
  if(input.targetQuotaMb!==512||input.sourceQuotaMb!==plans[0].input.sourceQuotaMb||
     owners.has(input.owner)||unallocated(input)&&input.sourceConfigSha256!==sourceConfigSha256)refuse();
  for(const id of [input.transaction,input.rollbackTransaction]){
   if(transactions.has(id))refuse();
   transactions.add(id);
  }
  owners.set(input.owner,plan);
  if(plan.version===1||plan.after.requests.some(row=>row.status==='approved'))reservedOwners++;
 }
 const unchanged=new Map<string,ExistingPoolSnapshot>();
 for(const record of structuredClone(existing)){
  if(!keys(record,['pool','before','hash'])||!equal(record,existingSnapshot(record.pool,record.before)))refuse();
  const id=record.pool.owner;
  if(owners.has(id)||unchanged.has(id))refuse();
  unchanged.set(id,record);
  reservedOwners++;
 }
 if(reservedOwners*512>163840||!plans.some(plan=>plan.version===1))refuse();
 return connection.begin(async tx=>{
  await tx`set local lock_timeout='3s'`;
  await tx`set local statement_timeout='5s'`;
  await tx`select pg_advisory_xact_lock(${capacityLock})`;
  // Block new owners and phantom projects for the entire maintenance snapshot.
  await tx`lock table users,projects,project_requests,audit_logs in share row exclusive mode`;
  const users=await tx`select id from users order by id limit 513`;
  const userIds=users.map(row=>String(row.id));
  if(!equal(userIds,[...owners.keys(),...unchanged.keys()].sort()))refuse();
  const summarize=checkOnly||direction==='apply'||expectedSummary!==undefined;
  const summaries=[];
  let replayed=0;
  for(const owner of userIds){
   const stable=unchanged.get(owner);
   if(stable){
    if(!equal(await locked(tx,owner),stable.before))refuse();
    if(summarize)summaries.push({
     owner,kind:'unchanged_allocated',planHash:null,transaction:null,
     targetGeneration:stable.pool.sourceGeneration,sourceQuotaMb:512,targetQuotaMb:512,
     sourceConfigSha256,sourceAbsenceSha256:null,...summaryRows(stable.before),
    });
    continue;
   }
   const plan=owners.get(owner)!;
   if(preparing){
    if(!equal(await locked(tx,owner),plan.before))refuse();
    const ids=[plan.input.transaction,plan.input.rollbackTransaction];
    if((await tx`select id from audit_logs where id in ${tx(ids)} limit 1`).length)refuse();
   }else if((await reconcileLocked(tx,plan,direction==='rollback',checkOnly)).replayed)replayed++;
   if(!summarize)continue;
   const input=plan.input;
   summaries.push({
    owner,kind:unallocated(input)?'unallocated':'allocated',planHash:plan.hash,
    transaction:input.transaction,targetGeneration:unallocated(input)?null:input.targetGeneration,
    sourceQuotaMb:input.sourceQuotaMb,targetQuotaMb:input.targetQuotaMb,sourceConfigSha256,
    sourceAbsenceSha256:unallocated(input)?input.sourceAbsenceSha256:null,
    ...summaryRows(plan.after),
   });
  }
  const dbJson=!summarize?null:bounded({format:'quota-db-summaries-v1',complete:true,userIds,owners:summaries});
  if(expectedSummary!==undefined&&(!dbJson||hash(dbJson)!==expectedSummary))refuse();
  return {dbJson,replayed};
 });
}

function summaryRows(snapshot:Snapshot){
 return {
    projects:snapshot.projects.map(p=>({id:p.id,uid:p.runtime_uid??1000,storageMb:p.storage_mb})),
    approvedReservations:snapshot.requests.filter(r=>r.status==='approved')
     .map(r=>({id:r.id,reservedStorageMb:r.reserved_storage_mb})),
 };
}
