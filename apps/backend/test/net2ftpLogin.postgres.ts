import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {auth} from '../src/auth.js';
import {hashToken,sessionCookie} from '../src/authTokens.js';
import {registerNet2ftpLogin} from '../src/net2ftpLogin.js';
import {registerErrorHandler} from '../src/errors.js';
import {migrate,sql,maria} from '../src/db.js';
import {config,net2FtpEnabled} from '../src/config.js';
import {CURRENT_TERMS_VERSION} from '../src/terms.js';

test('standalone net2ftp grants access to one running PHP project only',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 assert.equal(net2FtpEnabled,true);
 const owner=randomUUID(),other=randomUUID(),id=randomUUID(),second=randomUUID();
 const login='lab_'+id.slice(0,8),password=randomUUID(),origin=config.PANEL_ORIGIN;
 const slug='lab-'+id.slice(0,8);
 const app=Fastify();
 try{
  await migrate();
  await migrate();
  await app.register(cookie);
  registerErrorHandler(app);
  await auth(app);
  let container='instance-a';
  let duringInspection:(()=>Promise<void>)|undefined;
  registerNet2ftpLogin(app,{connection:sql,origins:[origin],start:async()=>{},running:async()=>{
   const action=duringInspection;
   duringInspection=undefined;
   await action?.();
   return container;
  }});
  const panel=randomUUID(),foreign=randomUUID();
  await sql`insert into users(id,username,email,password_hash,terms_version) values
   (${owner},${login},${owner+'@example.invalid'},'fixture',${CURRENT_TERMS_VERSION}),
   (${other},${'lab_'+second.slice(0,8)},${other+'@example.invalid'},'fixture',${CURRENT_TERMS_VERSION})`;
  await sql`insert into sessions(id,user_id,expires_at) values
   (${hashToken(panel)},${owner},now()+interval '1 hour'),(${hashToken(foreign)},${other},now()+interval '1 hour')`;
  await sql`insert into projects(id,user_id,name,slug,runtime,execution_mode,status) values
   (${id},${owner},'Lab',${slug},'php','docker','running'),
   (${second},${owner},'Lab2',${slug+'-two'},'php','docker','running')`;
  const access=(project:string)=>'/api/projects/'+project+'/net2ftp/access';
  const configure=(project:string,token=panel,secret=password)=>app.inject({method:'PUT',url:access(project),
   headers:{origin,cookie:sessionCookie+'='+token},payload:{password:secret}});
  assert.equal((await configure(id,foreign)).statusCode,404);
  assert.equal((await configure(id,panel,'short')).statusCode,400);
  assert.equal((await configure(id)).statusCode,200);
  const [stored]=await sql`select password_hash from net2ftp_access where project_id=${id}`;
  assert.ok(stored.password_hash.startsWith('$argon2id$')&&!stored.password_hash.includes(password));
  const enter=(user=login,secret=password,from=origin)=>app.inject({method:'POST',url:'/api/net2ftp/login',headers:{origin:from},payload:{login:user,password:secret}});
  assert.equal((await enter(login,password,'https://foreign.invalid')).statusCode,403);
  const denied=await enter(login,randomUUID());
  assert.equal(denied.statusCode,401);
  assert.deepEqual((await enter('unknown')).json(),denied.json());
  const first=await enter();
  assert.equal(first.statusCode,200);
  const issued=first.cookies[0];
  assert.ok(issued.secure&&issued.httpOnly&&issued.sameSite==='Strict'&&issued.path==='/'&&issued.maxAge===900);
  assert.notEqual(issued.name,sessionCookie);
  assert.ok(!first.body.includes(password)&&!first.body.includes(issued.value));
  const projectCookie=issued.name+'='+issued.value;
  const session=(value=projectCookie)=>app.inject({url:'/api/net2ftp/session',headers:{cookie:value}});
  assert.equal((await session()).statusCode,200);
  assert.equal((await session(sessionCookie+'='+panel)).statusCode,401);
  assert.equal((await app.inject({url:'/api/me',headers:{cookie:projectCookie}})).statusCode,401);
  assert.equal((await app.inject({url:access(id),headers:{cookie:projectCookie}})).statusCode,401);
  const authorization=(extra:Record<string,string>={})=>app.inject({url:'/api/net2ftp/authorize',headers:{cookie:projectCookie,
   'x-forwarded-uri':'/_net2ftp/'+id+'/client','x-forwarded-method':'POST','sec-fetch-dest':'iframe','sec-fetch-site':'same-origin',origin,...extra}});
  assert.equal((await authorization()).statusCode,204);
  for(const headers of [{'x-forwarded-uri':'/_net2ftp/'+second+'/client'},{'sec-fetch-site':'cross-site'},
   {'sec-fetch-dest':'document'},{origin:'null'},{'x-forwarded-method':'DELETE'}])assert.equal((await authorization(headers)).statusCode,403);
  container='replaced';
  assert.equal((await authorization()).statusCode,401);
  container='instance-a';
  await sql`update users set disabled=true where id=${owner}`;
  assert.equal((await session()).statusCode,401);
  await sql`update users set disabled=false where id=${owner}`;
  await sql`update projects set status='stopped' where id=${id}`;
  assert.equal((await session()).statusCode,401);
  await sql`update projects set status='running' where id=${id}`;
  assert.equal((await configure(second)).statusCode,200);
  assert.equal((await enter()).statusCode,401);
  const scoped=login+'/'+slug;
  // One project has exactly one winning session, even when requests
  // race. Another project's session must remain valid throughout.
  const [a,b,independent]=await Promise.all([enter(scoped),enter(scoped),enter(scoped+'-two')]);
  const issuedCookie=(reply:typeof a)=>{
   assert.equal(reply.statusCode,200);
   return issued.name+'='+reply.cookies[0].value;
  };
  const collisions=await Promise.all([session(issuedCookie(a)),session(issuedCookie(b))]);
  assert.deepEqual(collisions.map(r=>r.statusCode).sort(),[200,401]);
  const otherCookie=issuedCookie(independent);
  assert.equal((await session(otherCookie)).json().slug,slug+'-two');
  const next=await enter(scoped);
  assert.equal(next.statusCode,200);
  assert.equal((await session()).statusCode,401);
  const nextCookie=issued.name+'='+next.cookies[0].value;
  assert.equal((await app.inject({method:'POST',url:'/api/net2ftp/logout',headers:{origin,cookie:nextCookie}})).statusCode,200);
  assert.equal((await session(nextCookie)).statusCode,401);
  const before=await enter(scoped);
  await sql`update net2ftp_access set expires_at=now()-interval '1 second' where project_id=${id}`;
  assert.equal((await session(issued.name+'='+before.cookies[0].value)).statusCode,401);
  const prior=await enter(scoped);
  // Rotate after verification but before the matching grant is committed.
  duringInspection=async()=>{assert.equal((await configure(id,panel,randomUUID())).statusCode,200);};
  assert.equal((await enter(scoped)).statusCode,401);
  const replacement=randomUUID();
  assert.equal((await configure(id,panel,replacement)).statusCode,200);
  assert.equal((await session(issued.name+'='+prior.cookies[0].value)).statusCode,401);
  for(let n=0;n<5;n++)assert.equal((await enter(scoped)).statusCode,401);
  assert.equal((await enter(scoped,replacement)).statusCode,401);
  await sql`update net2ftp_access set retry_after=now()-interval '1 second' where project_id=${id}`;
  const active=await enter(scoped,replacement);
  assert.equal(active.statusCode,200);
  assert.equal((await app.inject({method:'DELETE',url:access(id),headers:{origin,cookie:sessionCookie+'='+panel}})).statusCode,200);
  assert.equal((await session(issued.name+'='+active.cookies[0].value)).statusCode,401);
  assert.equal((await enter(scoped,replacement)).statusCode,401);
  assert.equal((await session(otherCookie)).statusCode,200);
 }finally{await app.close();await sql.end();await maria.end()}
});
