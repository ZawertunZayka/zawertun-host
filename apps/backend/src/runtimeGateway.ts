import type {Sql} from 'postgres';
import {join} from 'node:path';
import {managedPhpResolver} from './projectProxy.js';
import {runtimeActivityClient,checkSocket} from './runtimeActivity.js';
import {managedHttpReader,PhpBusy} from './managedHttp.js';
import {openManagedGateway} from './managedGatewaySocket.js';

type Settings={
 directory:string;
 runtimeDirectory:string;
 baseDomain:string;
 forms?:boolean;
 uploads?:boolean;
};

// The caller owns the dedicated route pool. Never borrow the panel's SQL role.
export async function assertRouteReader(sql:Sql){
 const [row]=await sql`
  select current_user = 'zh_route_reader' and session_user = current_user
   and current_schema()='public'
   and 'projects'::regclass='public.projects'::regclass
   and 'users'::regclass='public.users'::regclass
   and 'rust_project_intents'::regclass='public.rust_project_intents'::regclass
   and not (r.rolsuper or r.rolcreatedb or r.rolcreaterole or r.rolreplication or r.rolbypassrls)
   and not exists (select from pg_auth_members where member=r.oid)
   and (select setting::int from pg_settings where name='statement_timeout') between 1 and 3000
   and not has_schema_privilege(current_user,'public','CREATE')
   and not exists (
    select from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p','v','m','f') and (
     has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
     or has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,TRIGGER')
     or exists (
      select from pg_attribute a where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      and has_column_privilege(current_user,c.oid,a.attnum,'SELECT')
      and not (
       (c.relname='projects' and a.attname in ('id','user_id','container_id','runtime','execution_mode','status','slug'))
       or (c.relname='users' and a.attname in ('id','disabled','banned','banned_until'))
       or (c.relname='rust_project_intents' and a.attname in ('project_id','epoch','revision','desired'))
      )
     )
    )
   ) as allowed
  from pg_roles r where r.rolname=current_user`;
 if(row?.allowed!==true)throw Error('PHP_ROUTE_READER_POLICY');
 // Compile the required projection without reading a tenant row.
 await sql`select p.id,p.user_id,p.container_id,p.runtime,p.execution_mode,p.status,p.slug,
   u.id,u.disabled,u.banned,u.banned_until,i.project_id,i.epoch,i.revision,i.desired
  from public.projects p join public.users u on u.id=p.user_id
  join public.rust_project_intents i on i.project_id=p.id where false`;
}

// Activate only after exclusive writer handoff. No public bind, Docker client
// or fallback to an IP supplied by a caller. The manager checks every lease.
export async function openRuntimeGateway(sql:Sql,settings:Settings){
 const {directory,runtimeDirectory,baseDomain,forms=false,uploads=false}=settings;
 if(directory===runtimeDirectory||uploads&&!forms)throw Error('PHP_GATEWAY_CONFIGURATION');
 const resolve=managedPhpResolver(sql,baseDomain);
 const control=join(runtimeDirectory,'control.sock');
 await Promise.all([checkSocket(control),checkSocket(join(runtimeDirectory,'http.sock'))]);
 await assertRouteReader(sql);
 const read=managedHttpReader({
  acquire:runtimeActivityClient(control),
  resolve:async host=>{
   try{return await resolve(host);}
   catch{throw new PhpBusy();}
  }
 });
 return openManagedGateway(directory,read,forms,uploads);
}
