import {randomUUID} from 'node:crypto';
import type {Sql,TransactionSql} from 'postgres';
import {z} from 'zod';

const known=Symbol('runtime-configuration-known-rejection');
function failure(statusCode:number,code:string){return Object.assign(new Error(code),{statusCode,code,[known]:true});}
async function safely<T>(operation:()=>Promise<T>):Promise<T>{
 try{return await operation();}catch(error){
  if(error&&typeof error==='object'&&known in error)throw error;
  throw Object.assign(new Error('RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN'),{statusCode:503,code:'RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN'});
 }
}
const identifier=z.uuid().refine(value=>value!=='00000000-0000-0000-0000-000000000000');
const resource=z.string().regex(/^[0-9a-f]{64}$/);
const recipeSchema=z.object({
 runtime:z.enum(['php','static']),slug:z.string().regex(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/),
 memoryMb:z.number().int().min(32).max(4096),nanoCpus:z.number().int().min(50000000).max(4000000000),pidsLimit:z.number().int().min(8).max(512),
 imageId:z.string().regex(/^sha256:[0-9a-f]{64}$/),networkId:resource,
}).strict();
export type RuntimeRecipe=z.infer<typeof recipeSchema>;
function validated<T>(schema:z.ZodType<T>,input:unknown):T{
 const result=schema.safeParse(input);if(!result.success)throw failure(400,'RUNTIME_CONFIGURATION_INVALID');return result.data;
}
/** Private approved recipe; never infer approval from the container under audit.
 * Existing desired-state ownership remains in rust_project_intents, not here.
 */
export const runtimeConfigurationMigration=`
CREATE TABLE IF NOT EXISTS project_runtime_configuration(
 project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES users(id),generation uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','applied','uncertain')),
 restore_mode boolean NOT NULL DEFAULT false,start_requested boolean NOT NULL,
 previous_container_id text CHECK(previous_container_id IS NULL OR previous_container_id ~ '^[0-9a-f]{64}$'),
 expected_runtime text NOT NULL CHECK(expected_runtime IN ('php','static')),
 expected_slug text NOT NULL CHECK(expected_slug ~ '^[a-z][a-z0-9-]{1,30}[a-z0-9]$'),
 expected_memory_mb integer NOT NULL CHECK(expected_memory_mb BETWEEN 32 AND 4096),
 expected_nano_cpus bigint NOT NULL CHECK(expected_nano_cpus BETWEEN 50000000 AND 4000000000),
 expected_pids_limit integer NOT NULL CHECK(expected_pids_limit BETWEEN 8 AND 512),
 expected_image_id text NOT NULL CHECK(expected_image_id ~ '^sha256:[0-9a-f]{64}$'),
 expected_network_id text NOT NULL CHECK(expected_network_id ~ '^[0-9a-f]{64}$'),
 applied_runtime text,applied_slug text,applied_memory_mb integer,applied_nano_cpus bigint,applied_pids_limit integer,
 applied_image_id text CHECK(applied_image_id IS NULL OR applied_image_id ~ '^sha256:[0-9a-f]{64}$'),
 applied_network_id text CHECK(applied_network_id IS NULL OR applied_network_id ~ '^[0-9a-f]{64}$'),
 container_id text CHECK(container_id IS NULL OR container_id ~ '^[0-9a-f]{64}$'),
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(NOT restore_mode OR NOT start_requested),
 CHECK(state<>'applied' OR (applied_runtime IS NOT NULL AND applied_runtime=expected_runtime AND applied_slug IS NOT NULL AND applied_slug=expected_slug AND applied_memory_mb IS NOT NULL AND applied_memory_mb=expected_memory_mb AND applied_nano_cpus IS NOT NULL AND applied_nano_cpus=expected_nano_cpus AND applied_pids_limit IS NOT NULL AND applied_pids_limit=expected_pids_limit AND applied_image_id IS NOT NULL AND applied_image_id=expected_image_id AND applied_network_id IS NOT NULL AND applied_network_id=expected_network_id AND container_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS project_runtime_configuration_container_id ON project_runtime_configuration(container_id) WHERE container_id IS NOT NULL;
`;
type ProjectRow={id:string;user_id:string;runtime:string;execution_mode:string;status:string;slug:string;memory_mb:number;container_id:string|null;available:boolean};
type ConfigurationRow={owner_id:string;generation:string;state:'pending'|'applied'|'uncertain';restore_mode:boolean;start_requested:boolean;previous_container_id:string|null;container_id:string|null;expected_runtime:string;expected_slug:string;expected_memory_mb:number;expected_nano_cpus:string;expected_pids_limit:number;expected_image_id:string;expected_network_id:string};
async function boundedTransaction(tx:TransactionSql){await tx`set local lock_timeout='3s'`;await tx`set local statement_timeout='5s'`;}
async function project(tx:TransactionSql,projectId:string,ownerId?:string){
 // The first lookup grants no authority: lock current user then project, matching
 // provisioning/capacity order, and verify ownership again after both locks.
 const [reference]=await tx<{user_id:string}[]>`select user_id from projects where id=${projectId} and (${ownerId??null}::uuid is null or user_id=${ownerId??null}::uuid)`;
 if(!reference)throw failure(404,'RUNTIME_CONFIGURATION_NOT_FOUND');
 const [owner]=await tx<{available:boolean}[]>`select not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${reference.user_id} for update`;
 const [row]=await tx<Omit<ProjectRow,'available'>[]>`select id,user_id,runtime,execution_mode,status,slug,memory_mb,container_id from projects where id=${projectId} and user_id=${reference.user_id} for update`;
 if(!owner||!row)throw failure(404,'RUNTIME_CONFIGURATION_NOT_FOUND');
 if(row.execution_mode!=='docker'||!['php','static'].includes(row.runtime)||!['creating','running','stopped'].includes(row.status))throw failure(409,'RUNTIME_CONFIGURATION_PROJECT_STATE');
 return {...row,available:owner.available};
}
function admission(row:ProjectRow,restore:boolean,start:boolean){
 if(!restore&&!row.available)throw failure(403,'RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED');
 if(!restore&&start&&row.status==='stopped')throw failure(409,'RUNTIME_CONFIGURATION_PROJECT_STATE');
 if(!restore&&!start&&row.status==='running')throw failure(409,'RUNTIME_CONFIGURATION_PROJECT_STATE');
 if(restore&&start)throw failure(400,'RUNTIME_CONFIGURATION_INVALID');
}
function sameProject(row:Pick<ProjectRow,'runtime'|'slug'|'memory_mb'>,recipe:Pick<RuntimeRecipe,'runtime'|'slug'|'memoryMb'>){
 return row.runtime===recipe.runtime&&row.slug===recipe.slug&&row.memory_mb===recipe.memoryMb;
}
export class RuntimeConfigurationStore{
 constructor(readonly connection:Sql){}
 /** Observation fence for legacy action routes, not Docker authorization or a
  * lock spanning external work. No missing policy is auto-adopted or written.
  * allowBlockedStop is exclusively for a trusted stop action, never wake/rebuild.
  */
 async assertApplied(projectId:string,ownerId:string,{allowBlockedStop=false}:{allowBlockedStop?:boolean}={}){
  validated(identifier,projectId);validated(identifier,ownerId);validated(z.boolean(),allowBlockedStop);
  await safely(async()=>this.connection.begin(async tx=>{
   await tx`set transaction isolation level repeatable read read only`;
   await boundedTransaction(tx);
   const [row]=await tx<ProjectRow[]>`select p.id,p.user_id,p.runtime,p.execution_mode,p.status,p.slug,p.memory_mb,p.container_id,not u.disabled and (not u.banned or (u.banned_until is not null and u.banned_until<=now())) as available from projects p join users u on u.id=p.user_id where p.id=${projectId} and p.user_id=${ownerId}`;
   if(!row)throw failure(404,'RUNTIME_CONFIGURATION_NOT_FOUND');
   if(!allowBlockedStop&&!row.available)throw failure(403,'RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED');
   if(row.execution_mode!=='docker'||!['php','static'].includes(row.runtime)||!['running','stopped'].includes(row.status))throw failure(409,'RUNTIME_CONFIGURATION_NEEDS_RECOVERY');
   const [current]=await tx<(ConfigurationRow&{applied_runtime:string|null;applied_slug:string|null;applied_memory_mb:number|null;applied_nano_cpus:string|null;applied_pids_limit:number|null;applied_image_id:string|null;applied_network_id:string|null})[]>`select * from project_runtime_configuration where project_id=${projectId}`;
   // Legacy compatibility is explicit and limited to established lifecycle
   // states. This does not claim that its old container has passed adoption.
   if(!current)return;
   if(current.state!=='applied')throw failure(409,'RUNTIME_CONFIGURATION_NEEDS_RECOVERY');
   const recipe=recipeSchema.safeParse({runtime:current.expected_runtime,slug:current.expected_slug,memoryMb:current.expected_memory_mb,nanoCpus:Number(current.expected_nano_cpus),pidsLimit:current.expected_pids_limit,imageId:current.expected_image_id,networkId:current.expected_network_id});
   if(!identifier.safeParse(current.generation).success||!recipe.success||!sameProject(row,recipe.data)
    ||current.owner_id!==row.user_id||current.container_id!==row.container_id||!resource.safeParse(current.container_id).success
    ||current.applied_runtime!==current.expected_runtime||current.applied_slug!==current.expected_slug||current.applied_memory_mb!==current.expected_memory_mb
    ||current.applied_nano_cpus!==current.expected_nano_cpus||current.applied_pids_limit!==current.expected_pids_limit
    ||current.applied_image_id!==current.expected_image_id||current.applied_network_id!==current.expected_network_id){
    throw failure(409,'RUNTIME_CONFIGURATION_DRIFT');
   }
  }));
 }

 async begin(projectId:string,ownerId:string,input:RuntimeRecipe,{restore=false,start=true}:{restore?:boolean;start?:boolean}={}){
  validated(identifier,projectId);validated(identifier,ownerId);const recipe=validated(recipeSchema,input);
  validated(z.object({restore:z.boolean(),start:z.boolean()}).refine(value=>!value.restore||!value.start),{restore,start});
  return safely(async()=>this.connection.begin(async tx=>{
   await boundedTransaction(tx);const row=await project(tx,projectId,ownerId);admission(row,restore,start);
   if(!sameProject(row,recipe)||row.container_id!==null&&!resource.safeParse(row.container_id).success)throw failure(409,'RUNTIME_CONFIGURATION_DRIFT');
   const [current]=await tx<ConfigurationRow[]>`select * from project_runtime_configuration where project_id=${projectId} for update`;
   if(current){
    if(current.state!=='applied')throw failure(409,'RUNTIME_CONFIGURATION_NEEDS_RECOVERY');
    if(current.owner_id!==row.user_id||current.container_id!==row.container_id)throw failure(409,'RUNTIME_CONFIGURATION_DRIFT');
   }
   const generation=randomUUID();
   await tx`insert into project_runtime_configuration(project_id,owner_id,generation,state,restore_mode,start_requested,previous_container_id,expected_runtime,expected_slug,expected_memory_mb,expected_nano_cpus,expected_pids_limit,expected_image_id,expected_network_id)
    values(${projectId},${row.user_id},${generation},'pending',${restore},${start},${row.container_id},${recipe.runtime},${recipe.slug},${recipe.memoryMb},${recipe.nanoCpus},${recipe.pidsLimit},${recipe.imageId},${recipe.networkId})
    on conflict(project_id) do update set generation=excluded.generation,state='pending',restore_mode=excluded.restore_mode,start_requested=excluded.start_requested,previous_container_id=excluded.previous_container_id,expected_runtime=excluded.expected_runtime,expected_slug=excluded.expected_slug,expected_memory_mb=excluded.expected_memory_mb,expected_nano_cpus=excluded.expected_nano_cpus,expected_pids_limit=excluded.expected_pids_limit,expected_image_id=excluded.expected_image_id,expected_network_id=excluded.expected_network_id,updated_at=now()`;
   return {generation,previousContainerId:row.container_id};
  }));
 }
 async complete(projectId:string,generation:string,containerId:string){
  validated(identifier,projectId);validated(identifier,generation);validated(resource,containerId);
  await safely(async()=>this.connection.begin(async tx=>{
   await boundedTransaction(tx);const row=await project(tx,projectId);
   const [current]=await tx<ConfigurationRow[]>`select * from project_runtime_configuration where project_id=${projectId} for update`;
   if(!current||current.generation!==generation||current.owner_id!==row.user_id)throw failure(409,'RUNTIME_CONFIGURATION_CONFLICT');
   // An exact replay acknowledges a transaction that already committed; it
   // performs no new start or admission. A later account block must not turn
   // this acknowledgement into a known rejection eligible for container cleanup.
   if(current.state==='applied'){
    if(current.container_id===containerId&&row.container_id===containerId)return;
    throw failure(409,'RUNTIME_CONFIGURATION_CONFLICT');
   }
   admission(row,current.restore_mode,current.start_requested);
   if(!sameProject(row,{runtime:current.expected_runtime as RuntimeRecipe['runtime'],slug:current.expected_slug,memoryMb:current.expected_memory_mb}))throw failure(409,'RUNTIME_CONFIGURATION_DRIFT');
   if(current.state!=='pending'||row.container_id!==current.previous_container_id)throw failure(409,'RUNTIME_CONFIGURATION_CONFLICT');
   await tx`update project_runtime_configuration set state='applied',applied_runtime=expected_runtime,applied_slug=expected_slug,applied_memory_mb=expected_memory_mb,applied_nano_cpus=expected_nano_cpus,applied_pids_limit=expected_pids_limit,applied_image_id=expected_image_id,applied_network_id=expected_network_id,container_id=${containerId},updated_at=now() where project_id=${projectId} and generation=${generation} and state='pending'`;
   await tx`update projects set container_id=${containerId} where id=${projectId}`;
  }));
 }
 async uncertain(projectId:string,generation:string){
  validated(identifier,projectId);validated(identifier,generation);
  await safely(async()=>this.connection.begin(async tx=>{
   await boundedTransaction(tx);
   await tx`update project_runtime_configuration set state='uncertain',updated_at=now() where project_id=${projectId} and generation=${generation} and state='pending'`;
  }));
 }
}
