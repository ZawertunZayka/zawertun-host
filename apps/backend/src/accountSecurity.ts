import {randomBytes} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import argon2 from 'argon2';
import {z} from 'zod';
import {audit,sql} from './db.js';
import {config} from './config.js';
import {schoolDomain} from './schoolAuthConfig.js';
import {sendPasswordResetEmail,verificationEmailConfigured} from './email.js';
import {fail,hashToken,sessionCookie,sessionCookieOptions} from './authTokens.js';

const tokenSchema=z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const passwordSchema=z.string().min(12).max(128);

export function registerAccountSecurityRoutes(app:FastifyInstance){
 app.post('/api/auth/password/request',{bodyLimit:1024,config:{rateLimit:{max:5,timeWindow:'1 hour'}}},async(req)=>{
  if(config.AUTH_MODE==='microsoft')throw fail(403,'SCHOOL_MICROSOFT_REQUIRED');
  const {email}=z.object({email:z.email().max(254).transform(value=>value.toLowerCase())}).parse(req.body);
  if(!verificationEmailConfigured())throw fail(503,'PASSWORD_EMAIL_UNAVAILABLE');
  const token=randomBytes(32).toString('base64url');
  const digest=hashToken(token);
  const [delivery]=await sql`with eligible as (
   select id,email from users where email=${email} and email_verified and role='user'
   and not disabled and (not banned or banned_until<=now())
   and (${config.AUTH_MODE}<>'school_email' or
    (school_email_verified_at is not null and split_part(lower(email),'@',2)=${schoolDomain})) for update
  ), issued as (
   insert into password_reset_tokens(user_id,token_hash,expires_at)
   select id,${digest},now()+interval '30 minutes' from eligible
   on conflict(user_id) do update set token_hash=excluded.token_hash,issued_at=now(),expires_at=excluded.expires_at
   where password_reset_tokens.issued_at<now()-interval '10 minutes'
   returning user_id
  ) select email from eligible join issued on issued.user_id=eligible.id`;
  if(delivery){
   // Transport timing must not distinguish known addresses in HTTP responses.
   void sendPasswordResetEmail(delivery.email,token).catch(async()=>{
    req.log.warn('Password reset email delivery failed');
    await sql`delete from password_reset_tokens where token_hash=${digest}`.catch(()=>{});
   });
  }
  return {ok:true};
 });
 app.post('/api/auth/password/reset',{bodyLimit:2048,config:{rateLimit:{max:8,timeWindow:'15 minutes'}}},async(req,reply)=>{
  if(config.AUTH_MODE==='microsoft')throw fail(403,'SCHOOL_MICROSOFT_REQUIRED');
  const {token,password}=z.object({token:tokenSchema,password:passwordSchema}).parse(req.body);
  const digest=hashToken(token);
  const [candidate]=await sql`select user_id from password_reset_tokens where token_hash=${digest} and expires_at>now()`;
  if(!candidate)throw fail(400,'PASSWORD_RESET_INVALID');
  const passwordHash=await argon2.hash(password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
  const userId=await sql.begin(async tx=>{
   const [account]=await tx`select id from users where id=${candidate.user_id}
    and email_verified and role='user' and not disabled and (not banned or banned_until<=now())
   and (${config.AUTH_MODE}<>'school_email' or
    (school_email_verified_at is not null and split_part(lower(email),'@',2)=${schoolDomain})) for update`;
   if(!account)return null;
   const [consumed]=await tx`delete from password_reset_tokens
    where user_id=${account.id} and token_hash=${digest} and expires_at>now() returning user_id`;
   if(!consumed)return null;
   await tx`update users set password_hash=${passwordHash} where id=${account.id}`;
   await tx`delete from sessions where user_id=${account.id}`;
   return String(account.id);
  });
  if(!userId)throw fail(400,'PASSWORD_RESET_INVALID');
  await audit(userId,'account.password.reset').catch(()=>req.log.warn('Password reset audit could not be recorded'));
  reply.clearCookie(sessionCookie,sessionCookieOptions);
  return {ok:true};
 });
 app.get('/api/me/sessions',async(req:any)=>{
  const current=hashToken(req.cookies[sessionCookie]??'');
  return sql`select public_id as id,created_at,expires_at,id=${current} as current
   from sessions where user_id=${req.user.id} and expires_at>now() order by expires_at desc`;
 });
 app.delete('/api/me/sessions/:id',async(req:any,reply)=>{
  const id=z.uuid().parse(req.params.id);
  const [target]=await sql`delete from sessions where user_id=${req.user.id} and public_id=${id}
   returning id=${hashToken(req.cookies[sessionCookie]??'')} as current`;
  if(!target)throw fail(404,'SESSION_NOT_FOUND');
  if(target.current)reply.clearCookie(sessionCookie,sessionCookieOptions);
  return {ok:true};
 });
}
