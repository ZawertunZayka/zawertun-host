import type {Sql} from 'postgres';
import {z} from 'zod';

const identity=z.object({projectId:z.uuid(),ownerId:z.uuid(),state:z.enum(['running','exited','created']),runtime:z.enum(['static','php'])});
function failure(code:string){return Object.assign(new Error(code),{code});}

/** Operator restore only, never tenant authorization. Keep user→project locks
 * until the accepted broker start finishes, so an account block cannot commit
 * between authorization and dispatch. External Docker effects are not a DB
 * transaction: the restore caller must stop attempted runtimes on any failure.
 */
export async function resumeRestoredRuntime(connection:Sql,input:{projectId:string;ownerId:string;state:string;runtime:string},start:()=>Promise<unknown>):Promise<boolean>{
 const parsed=identity.safeParse(input);
 if(!parsed.success)throw failure('RESTORE_RUNTIME_INVALID');
 if(parsed.data.state!=='running')return false;
 const request=parsed.data;
 let startFailure=false;
 try{
  return await connection.begin(async tx=>{
   await tx`set local lock_timeout='3s'`;
   await tx`set local statement_timeout='5s'`;
   // Restore is exclusive maintenance. Do not silently drop authorization
   // locks while an already accepted broker operation still awaits completion.
   await tx`set local idle_in_transaction_session_timeout='0'`;
   const [owner]=await tx<{available:boolean}[]>`select not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${request.ownerId} for update`;
   const [project]=await tx<{user_id:string;runtime:string;execution_mode:string;status:string}[]>`select user_id,runtime,execution_mode,status from projects where id=${request.projectId} for update`;
   if(!owner||!project||project.user_id!==request.ownerId||project.execution_mode!=='docker'||project.runtime!==request.runtime)throw failure('RESTORE_RUNTIME_DRIFT');
   if(!owner.available||project.status==='stopped')return false;
   if(project.status!=='running')throw failure('RESTORE_RUNTIME_DRIFT');
   try{await start();}catch{startFailure=true;throw failure('RESTORE_RUNTIME_START_FAILED');}
   return true;
  });
 }catch(error){
  // Driver diagnostics and broker errors can contain configuration or secrets.
  const code=(error as {code?:string})?.code;
  if(startFailure)throw failure('RESTORE_RUNTIME_START_FAILED');
  if(code==='RESTORE_RUNTIME_DRIFT')throw failure(code);
  throw failure('RESTORE_RUNTIME_UNCONFIRMED');
 }
}
