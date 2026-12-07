import {randomUUID} from 'node:crypto';
import type {Sql,TransactionSql} from 'postgres';
import {z} from 'zod';

// A pasted final newline is canonicalized, never embedded in Docker Env.
export const sftpPublicKey=z.string().max(2000).trim().min(1)
 .regex(/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/]+=*(?: [^\r\n]*)?$/)
 .refine(value=>!/\p{Cc}/u.test(value));
const known=Symbol('sftp-configuration-known-rejection');
function failure(statusCode:number,code:string){return Object.assign(new Error(code),{statusCode,code,[known]:true});}
async function safely<T>(operation:()=>Promise<T>):Promise<T>{
 try{return await operation();}catch(error){
  if(error&&typeof error==='object'&&known in error)throw error;
  // Driver diagnostics may contain a failing row or SQL parameters, including
  // the public key. Preserve no raw cause/detail/parameters in propagated errors.
  throw Object.assign(new Error('SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN'),{statusCode:503,code:'SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN'});
 }
}
const identifier=z.uuid();
const image=z.string().regex(/^sha256:[0-9a-f]{64}$/);
const resource=z.string().regex(/^[0-9a-f]{64}$/);
const network=z.enum(['zawertun-sftp','zawertun-egress']);
const portNumber=z.number().int().min(1024).max(65535);
function validated<T>(schema:z.ZodType<T>,input:unknown):T{
 const result=schema.safeParse(input);
 if(!result.success)throw failure(400,'SFTP_CONFIGURATION_INVALID');
 return result.data;
}

/** Private configuration, deliberately excluded from public projects SELECTs.
 * No legacy Env adoption or automatic pending-operation expiry is performed.
 */
export const sftpConfigurationMigration=`
CREATE TABLE IF NOT EXISTS project_sftp_configuration(
 project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES users(id),
 generation uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','applied','uncertain')),
 restore_mode boolean NOT NULL DEFAULT false,
 desired_public_key text NOT NULL CHECK(length(desired_public_key) BETWEEN 1 AND 2000 AND desired_public_key !~ '[[:cntrl:]]'),
 expected_image_id text NOT NULL CHECK(expected_image_id ~ '^sha256:[0-9a-f]{64}$'),
 network_name text NOT NULL CHECK(network_name IN ('zawertun-sftp','zawertun-egress')),
 expected_network_id text NOT NULL CHECK(expected_network_id ~ '^[0-9a-f]{64}$'),
 applied_public_key text CHECK(applied_public_key IS NULL OR (length(applied_public_key) BETWEEN 1 AND 2000 AND applied_public_key !~ '[[:cntrl:]]')),
 applied_image_id text CHECK(applied_image_id IS NULL OR applied_image_id ~ '^sha256:[0-9a-f]{64}$'),
 applied_network_name text CHECK(applied_network_name IS NULL OR applied_network_name IN ('zawertun-sftp','zawertun-egress')),
 applied_network_id text CHECK(applied_network_id IS NULL OR applied_network_id ~ '^[0-9a-f]{64}$'),
 container_id text CHECK(container_id IS NULL OR container_id ~ '^[0-9a-f]{64}$'),
 port integer CHECK(port IS NULL OR port BETWEEN 1024 AND 65535),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(state<>'applied' OR (applied_public_key=desired_public_key AND applied_image_id=expected_image_id AND applied_network_name=network_name AND applied_network_id=expected_network_id AND applied_public_key IS NOT NULL AND applied_image_id IS NOT NULL AND applied_network_name IS NOT NULL AND applied_network_id IS NOT NULL AND container_id IS NOT NULL AND port IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS project_sftp_configuration_container_id ON project_sftp_configuration(container_id) WHERE container_id IS NOT NULL;
`;

type ProjectRow={id:string;user_id:string;runtime:string;execution_mode:string;status:string;sftp_port:number|null;available:boolean};
type ConfigurationRow={owner_id:string;generation:string;state:'pending'|'applied'|'uncertain';restore_mode:boolean;container_id:string|null;port:number|null};
async function boundedTransaction(tx:TransactionSql){
 await tx`set local lock_timeout='3s'`;
 await tx`set local statement_timeout='5s'`;
}
async function project(tx:TransactionSql,projectId:string,ownerId?:string){
 // Match capacity/finalization's user -> project lock order. The first lookup
 // grants no authority; ownership and lifecycle are checked again under locks.
 const [reference]=await tx<{user_id:string}[]>`select user_id from projects where id=${projectId} and (${ownerId??null}::uuid is null or user_id=${ownerId??null}::uuid)`;
 if(!reference)throw failure(404,'SFTP_CONFIGURATION_NOT_FOUND');
 const [owner]=await tx<{available:boolean}[]>`select not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${reference.user_id} for update`;
 const [row]=await tx<Omit<ProjectRow,'available'>[]>`select id,user_id,runtime,execution_mode,status,sftp_port from projects where id=${projectId} and user_id=${reference.user_id} for update`;
 if(!owner||!row)throw failure(404,'SFTP_CONFIGURATION_NOT_FOUND');
 if(row.execution_mode!=='docker'||!['static','php'].includes(row.runtime)||!['running','stopped'].includes(row.status))throw failure(409,'SFTP_CONFIGURATION_PROJECT_STATE');
 return {...row,available:owner.available};
}
export class SftpConfigurationStore{
 constructor(readonly connection:Sql){}
 async begin(projectId:string,ownerId:string,key:string,imageId:string,networkName:string,{restore=false,networkId}:{restore?:boolean;networkId:string}){
  validated(identifier,projectId);validated(identifier,ownerId);
  const canonical=validated(sftpPublicKey,key);validated(image,imageId);validated(network,networkName);validated(resource,networkId);
  return safely(async()=>this.connection.begin(async tx=>{
   await boundedTransaction(tx);
   const row=await project(tx,projectId,ownerId);
   if(!restore&&!row.available)throw failure(403,'SFTP_CONFIGURATION_ACCOUNT_BLOCKED');
   if(!restore&&row.status!=='running')throw failure(409,'SFTP_CONFIGURATION_PROJECT_STATE');
   if(restore&&!portNumber.safeParse(row.sftp_port).success)throw failure(409,'SFTP_CONFIGURATION_SAVED_PORT_REQUIRED');
   if(row.sftp_port!==null&&!portNumber.safeParse(row.sftp_port).success)throw failure(409,'SFTP_CONFIGURATION_PROJECT_STATE');
   const [current]=await tx<ConfigurationRow[]>`select owner_id,generation,state,restore_mode,container_id,port from project_sftp_configuration where project_id=${projectId} for update`;
   if(current){
    if(current.state!=='applied')throw failure(409,'SFTP_CONFIGURATION_NEEDS_RECOVERY');
    if(current.owner_id!==row.user_id||current.port!==row.sftp_port)throw failure(409,'SFTP_CONFIGURATION_DRIFT');
   }
   const generation=randomUUID();
   await tx`insert into project_sftp_configuration(project_id,owner_id,generation,state,restore_mode,desired_public_key,expected_image_id,network_name,expected_network_id) values(${projectId},${row.user_id},${generation},'pending',${restore},${canonical},${imageId},${networkName},${networkId}) on conflict(project_id) do update set generation=excluded.generation,state='pending',restore_mode=excluded.restore_mode,desired_public_key=excluded.desired_public_key,expected_image_id=excluded.expected_image_id,network_name=excluded.network_name,expected_network_id=excluded.expected_network_id,updated_at=now()`;
   return {generation,port:row.sftp_port};
  }));
 }
 async complete(projectId:string,generation:string,containerId:string,port:number){
  validated(identifier,projectId);validated(identifier,generation);validated(resource,containerId);validated(portNumber,port);
  await safely(async()=>this.connection.begin(async tx=>{
   await boundedTransaction(tx);
   const row=await project(tx,projectId);
   const [current]=await tx<ConfigurationRow[]>`select owner_id,generation,state,restore_mode,container_id,port from project_sftp_configuration where project_id=${projectId} for update`;
   if(!current||current.generation!==generation)throw failure(409,'SFTP_CONFIGURATION_CONFLICT');
   if(current.owner_id!==row.user_id)throw failure(409,'SFTP_CONFIGURATION_CONFLICT');
   if(current.state==='applied'){
    if(current.container_id===containerId&&current.port===port&&row.sftp_port===port)return;
    throw failure(409,'SFTP_CONFIGURATION_CONFLICT');
   }
   if(current.state!=='pending')throw failure(409,'SFTP_CONFIGURATION_CONFLICT');
   if(!current.restore_mode&&!row.available)throw failure(403,'SFTP_CONFIGURATION_ACCOUNT_BLOCKED');
   if(!current.restore_mode&&row.status!=='running')throw failure(409,'SFTP_CONFIGURATION_PROJECT_STATE');
   await tx`update project_sftp_configuration set state='applied',applied_public_key=desired_public_key,applied_image_id=expected_image_id,applied_network_name=network_name,applied_network_id=expected_network_id,container_id=${containerId},port=${port},updated_at=now() where project_id=${projectId} and generation=${generation} and state='pending'`;
   await tx`update projects set sftp_port=${port} where id=${projectId}`;
  }));
 }
 async uncertain(projectId:string,generation:string){
  validated(identifier,projectId);validated(identifier,generation);
  // Applied or newer generations can never be invalidated by an old failure.
  await safely(async()=>this.connection.begin(async tx=>{
   await boundedTransaction(tx);
   await tx`update project_sftp_configuration set state='uncertain',updated_at=now() where project_id=${projectId} and generation=${generation} and state='pending'`;
  }));
 }
}

/** Full restore is an operator-authorized path. Prefer persisted approved key
 * configuration when present; never silently replace it with a Docker-derived
 * legacy manifest key. Old snapshots without this table's rows stay supported. */
export function restoredSftpKey(project:{id:string;user_id:string;sftp_port:number|null},manifestKey:unknown,
 saved?:{owner_id:string;state:string;applied_public_key:string|null;port:number|null}){
 const key=validated(sftpPublicKey,manifestKey);
 if(!saved)return key;
 if(saved.state!=='applied'||saved.owner_id!==project.user_id||saved.port!==project.sftp_port||saved.applied_public_key!==key){
  throw failure(409,'SFTP_CONFIGURATION_RESTORE_MISMATCH');
 }
 return key;
}
