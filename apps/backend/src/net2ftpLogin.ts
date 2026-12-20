import {randomBytes} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Sql} from 'postgres';
import {z} from 'zod';
import {fail,hashToken,sessionCookieOptions} from './authTokens.js';
import {hashPassword,verifyPassword} from './passwords.js';
import {allowedOrigin} from './security.js';
import {CURRENT_TERMS_VERSION} from './terms.js';

// One independent, short-lived session per project. No foreign key to panel sessions.
export const net2ftpLoginMigration=`
CREATE TABLE IF NOT EXISTS net2ftp_access(
 project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 password_hash text NOT NULL,
 generation uuid NOT NULL DEFAULT gen_random_uuid(),
 failed int NOT NULL DEFAULT 0,
 retry_after timestamptz,
 session_hash text UNIQUE,
 container_id text,
 expires_at timestamptz
);`;
export const net2ftpPublicRoutes=['/api/net2ftp/login','/api/net2ftp/logout','/api/net2ftp/session','/api/net2ftp/authorize'];
const cookie='__Host-zh-net2ftp';
const ttl=900;
const password=z.string().min(12).max(128).refine(s=>s.trim().length>=12);
const invalid=()=>fail(401,'NET2FTP_LOGIN_FAILED');
const expired=()=>fail(401,'NET2FTP_SESSION_EXPIRED');
const sessionHash=(req:any)=>hashToken(req.cookies[cookie]??'');
const bridge=(token:string)=>hashToken('frame:'+token);
const scope=(id:string)=>`/_net2ftp/${id}/client`;
type Services={
 connection:Sql;
 origins:string[];
 start:(id:string,owner:string)=>Promise<void>;
 running:(id:string)=>Promise<string|null>;
};
export function registerNet2ftpLogin(app:FastifyInstance,{connection:sql,origins,start,running}:Services){
 const fallback=hashPassword(randomBytes(32).toString('hex'));
 const eligible=sql`p.status='running' and p.runtime='php' and p.execution_mode='docker'
  and not u.disabled and (not u.banned or u.banned_until<=now()) and u.terms_version=${CURRENT_TERMS_VERSION}`;
 const grant=sql`from net2ftp_access a join projects p on p.id=a.project_id and p.user_id=a.owner_id
   join users u on u.id=p.user_id where ${eligible}`;
 const settings='/api/projects/:id/net2ftp/access';
 async function owner(req:any){
  const id=z.uuid().parse(req.params.id);
  const [row]=await sql`select p.id,p.user_id,u.username,p.slug,a.project_id is not null as enabled
   from projects p join users u on u.id=p.user_id
   left join net2ftp_access a on a.project_id=p.id and a.owner_id=p.user_id
   where p.id=${id} and p.user_id=${req.user.id} and p.runtime='php' and p.execution_mode='docker'`;
  if(!row)throw fail(404,'Project not found');
  return row;
 }
 app.get(settings,async req=>{
  const p=await owner(req);
  return {login:p.username,slug:p.slug,enabled:p.enabled};
 });
 app.put(settings,{bodyLimit:1024,config:{rateLimit:{max:4,timeWindow:'1 minute'}}},async req=>{
  const p=await owner(req);
  const input=z.object({password}).strict().parse(req.body);
  const digest=await hashPassword(input.password);
  await start(p.id,p.user_id);
  await sql.begin(async tx=>{
   const [valid]=await tx`select p.id from projects p join users u on u.id=p.user_id
    where p.id=${p.id} and p.user_id=${p.user_id} and ${eligible} for update of p`;
   if(!valid)throw fail(409,'NET2FTP_NOT_RUNNING');
   await tx`insert into net2ftp_access(project_id,owner_id,password_hash) values(${p.id},${p.user_id},${digest})
    on conflict(project_id) do update set owner_id=excluded.owner_id,password_hash=excluded.password_hash,
     generation=gen_random_uuid(),failed=0,retry_after=null,session_hash=null,expires_at=null,container_id=null`;
   await tx`insert into audit_logs(id,user_id,action) values(gen_random_uuid(),${p.user_id},${'net2ftp.password:'+p.id})`;
  });
  return {ok:true};
 });
 app.delete(settings,async req=>{
  const p=await owner(req);
  await sql.begin(async tx=>{
   await tx`delete from net2ftp_access where project_id=${p.id} and owner_id=${p.user_id}`;
   await tx`insert into audit_logs(id,user_id,action) values(gen_random_uuid(),${p.user_id},${'net2ftp.revoke:'+p.id})`;
  });
  return {ok:true};
 });
 app.post('/api/net2ftp/login',{bodyLimit:1024,config:{rateLimit:{max:6,timeWindow:'5 minutes'}}},async(req,reply)=>{
  const input=z.object({login:z.string().trim().min(1).max(96),password}).strict().safeParse(req.body);
  if(!input.success)throw invalid();
  // The optional /slug disambiguates two projects with the same owner.
  const [username,slug,...extra]=input.data.login.split('/');
  if(extra.length||slug==='')throw invalid();
  const candidates=await sql`select a.project_id,a.owner_id,a.generation,a.password_hash,p.name,
   (a.retry_after>now()) as locked ${grant} and u.username=${username}
   and (${slug??null}::text is null or p.slug=${slug??null}) limit 2`;
  const row=candidates.length===1?candidates[0]:undefined;
  const ok=await verifyPassword(row&&!row.locked?row.password_hash:await fallback,input.data.password);
  if(!row||row.locked)throw invalid();
  if(!ok){
   await sql`update net2ftp_access set failed=(failed+1)%5,
    retry_after=case when failed>=4 then now()+interval '5 minutes' else null end
    where project_id=${row.project_id} and generation=${row.generation} and (retry_after is null or retry_after<=now())`;
   throw invalid();
  }
  const container=await running(row.project_id);
  if(!container)throw fail(409,'NET2FTP_NOT_RUNNING');
  const token=randomBytes(32).toString('base64url');
  await sql.begin(async tx=>{
   const [issued]=await tx`update net2ftp_access set failed=0,retry_after=null,
    session_hash=${hashToken(token)},container_id=${container},expires_at=now()+make_interval(secs=>${ttl})
    where project_id=${row.project_id} and generation=${row.generation} and (retry_after is null or retry_after<=now())
    and project_id in (select a.project_id ${grant} and a.project_id=${row.project_id}) returning project_id`;
   if(!issued)throw invalid();
   await tx`insert into audit_logs(id,user_id,action) values(gen_random_uuid(),${row.owner_id},${'net2ftp.login:'+row.project_id})`;
  });
  reply.setCookie(cookie,token,{...sessionCookieOptions,maxAge:ttl});
  return {path:scope(row.project_id),name:row.name,remaining:ttl,bridge:bridge(token)};
 });
 async function session(req:any){
  if(!req.cookies[cookie])throw expired();
  const [row]=await sql`select p.name,p.id,p.slug,a.container_id,ceil(extract(epoch from a.expires_at-now()))::int as remaining ${grant}
   and a.session_hash=${sessionHash(req)} and a.expires_at>now()`;
  if(!row||!row.container_id||await running(row.id)!==row.container_id)throw expired();
  return {path:scope(row.id),name:row.name,slug:row.slug,remaining:row.remaining,bridge:bridge(req.cookies[cookie])};
 }
 app.get('/api/net2ftp/session',session);
 app.post('/api/net2ftp/logout',async(req,reply)=>{
  await sql`update net2ftp_access set session_hash=null,container_id=null,expires_at=null where session_hash=${sessionHash(req)}`;
  reply.clearCookie(cookie,sessionCookieOptions);
  return {ok:true};
 });
 app.get('/api/net2ftp/authorize',async(req,reply)=>{
  // forward_auth overwrites these fields from the actual browser request.
  const method=req.headers['x-forwarded-method'];
  if(req.headers['sec-fetch-dest']!=='iframe'||req.headers['sec-fetch-site']!=='same-origin'||
     (method!=='GET'&&method!=='POST')||(method==='POST'&&!allowedOrigin(req.headers.origin,origins)))throw fail(403,'Invalid origin');
  const current=await session(req);
  if(req.headers['x-forwarded-uri']!==current.path)throw fail(403,'Project not found');
  return reply.header('X-ZH-Bridge',current.bridge).code(204).send();
 });
}
