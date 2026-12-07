import {randomUUID} from 'node:crypto';
import type {Sql} from 'postgres';

type Project={id:string;user_id:string;slug:string;runtime:string;execution_mode:string};
const known=Symbol('known-project-finalization-rejection');
function rejected(code:string){return Object.assign(new Error(code),{code,statusCode:409,[known]:true});}
export function requireProvisionedFileMutation(project:{status:string}){
 if(['creating','deleting','provision_failed'].includes(project.status))throw rejected('PROJECT_PROVISIONING_STATE_CHANGED');
}

/** Final public admission is fresh and ordered user -> project, like reservation.
 * Runtime approval alone cannot authorize a later status/domain write. */
export async function finalizeProjectProvisioning(connection:Sql,project:Project,hostname:string):Promise<void>{
 try{
  await connection.begin(async tx=>{
   await tx`set local lock_timeout='3s'`;
   await tx`set local statement_timeout='5s'`;
   const [owner]=await tx<{available:boolean}[]>`select not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${project.user_id} for update`;
   const [current]=await tx<(Project&{status:string})[]>`select id,user_id,slug,runtime,execution_mode,status from projects where id=${project.id} for update`;
   if(!owner?.available)throw rejected('PROJECT_PROVISIONING_ACCOUNT_BLOCKED');
   if(!current||current.user_id!==project.user_id||current.slug!==project.slug||current.runtime!==project.runtime||current.execution_mode!==project.execution_mode)throw rejected('PROJECT_PROVISIONING_STATE_CHANGED');
   if(current.status==='running'){
    const [existing]=await tx`select id from domains where project_id=${project.id} and hostname=${hostname}`;
    if(existing)return;
   }
   if(current.status!=='creating')throw rejected('PROJECT_PROVISIONING_STATE_CHANGED');
   await tx`insert into domains(id,project_id,hostname) values(${randomUUID()},${project.id},${hostname})`;
   await tx`update projects set status='running' where id=${project.id}`;
  });
 }catch(error){
  if(error&&typeof error==='object'&&known in error)throw error;
  // Commit may already have succeeded. Neither driver detail nor an automatic
  // destructive cleanup can safely resolve this acknowledgement failure.
  throw Object.assign(new Error('PROJECT_PROVISIONING_PERSISTENCE_UNCERTAIN'),{code:'PROJECT_PROVISIONING_PERSISTENCE_UNCERTAIN',statusCode:503});
 }
}
