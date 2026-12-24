import {randomBytes,randomUUID} from 'node:crypto';
import type {Sql,TransactionSql} from 'postgres';
import {fail} from './authTokens.js';
import {provisionTenant} from './mariaTenant.js';

type OwnerProject={id:string;user_id:string};
export async function assertDatabaseSlot(sql:Sql|TransactionSql,owner:string,limit:number){
 const [{count}]=await sql`select count(*)::int as count from databases d join projects p on p.id=d.project_id where p.user_id=${owner}`;
 if(count>=limit)throw fail(409,'Database quota reached');
}

// Both the manual API and the template use this path. Register before invoking
// PHP so interrupted installations remain attributable to their project.
export async function createProjectDatabase(sql:Sql,maria:Parameters<typeof provisionTenant>[0],encrypt:(s:string)=>string,p:OwnerProject,limit:number,installing=false){
 const database='p'+p.id.replaceAll('-','').slice(0,12)+'x'+randomBytes(6).toString('hex');
 const password=randomBytes(24).toString('hex');
 await sql.begin(async tx=>{
  await tx`set local lock_timeout='3s'`;
  const [user]=await tx`select id from users where id=${p.user_id} and not disabled and (not banned or banned_until<=now()) for update`;
  const [project]=await tx`select status from projects where id=${p.id} and user_id=${p.user_id} and execution_mode='docker' for update`;
  if(!user||!project||!(installing?project.status==='creating':['running','stopped'].includes(project.status)))throw fail(409,'PROJECT_PROVISIONING_STATE_CHANGED');
  await assertDatabaseSlot(tx,p.user_id,limit);
  await provisionTenant(maria,database,password,async()=>{
   await tx`insert into databases(id,project_id,db_name,db_user,encrypted_password) values(${randomUUID()},${p.id},${database},${database},${encrypt(password)})`;
  });
 });
 return {database,password};
}
