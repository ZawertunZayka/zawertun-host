import {randomBytes,randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {verifyPassword} from './passwords.js';
import {z} from 'zod';
import {sql,audit} from './db.js';
import {config} from './config.js';
import {fail,hashToken,sessionCookie,sessionCookieOptions} from './authTokens.js';
import {loginIdentifier} from './security.js';
import {microsoftOidc,type OidcFlow,type SchoolIdentity} from './microsoftOidc.js';
import {microsoftCallbackPath,type MicrosoftConfig} from './schoolAuthConfig.js';

const browserCookie='__Host-zh-oidc';
const browserOptions={path:'/',httpOnly:true,secure:true,sameSite:'lax'} as const;
const randomToken=()=>randomBytes(32).toString('base64url');
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const fakePasswordHash='$argon2id$v=19$m=19456,t=2,p=1$N2UyNGE5MzM0NTI4NDZjZQ$M3DtbcLRHwLfOyHUeyvsoOtZwuRXIm73EcW/+bSmH1A';
const requestSchema=z.object({
 linkTo:z.object({identifier:loginIdentifier,password:z.string().min(12).max(128)}).optional(),
});

type LinkProof={userId:string;passwordDigest:string};
function safeMicrosoftFailure(error:unknown){
 const value=error&&typeof error==='object'?error as Record<string,unknown>:{};
 const message=typeof value.message==='string'?value.message:'';
 const stages:Record<string,string>={
  'School membership required':'school_member_claim_rejected',
  'School tenant required':'school_tenant_claim_rejected',
  'External identities are unavailable':'guest_identity_rejected',
  'Student group membership required':'student_group_rejected',
 };
 const safeCode=(entry:unknown)=>typeof entry==='string'&&/^[A-Za-z0-9._-]{1,64}$/.test(entry)?entry:undefined;
 return {
  stage:stages[message]??'oidc_exchange_or_token_verification',
  errorType:safeCode(value.name),
  code:safeCode(value.code),
  providerError:safeCode(value.error),
  httpStatus:typeof value.status==='number'&&Number.isInteger(value.status)?value.status:undefined,
 };
}
export type IdentityProvider={
 authorize(flow:OidcFlow):Promise<URL>;
 identify(callback:URL,flow:OidcFlow):Promise<SchoolIdentity>;
};

async function linkProof(credentials:z.infer<typeof requestSchema>['linkTo']):Promise<LinkProof|null>{
 if(!credentials)return null;
 const [account]=await sql`select u.id,u.password_hash from users u
  where (u.email=${credentials.identifier.toLowerCase()} or u.username=${credentials.identifier})
  and u.role='user' and not u.disabled and (not u.banned or u.banned_until<=now())
  and not exists(select 1 from microsoft_identities where user_id=u.id) limit 1`;
 const valid=await verifyPassword(account?.password_hash??fakePasswordHash,credentials.password);
 if(!account||!valid)throw fail(401,'SCHOOL_LINK_INVALID');
 return {userId:account.id,passwordDigest:hashToken(account.password_hash)};
}

async function provisionSchoolSession(identity:SchoolIdentity,link:LinkProof|null,token:string){
 const {tenantId,objectId}=identity;
 return sql.begin(async tx=>{
  // The tenant and object pair must resolve to one account even on simultaneous callbacks.
  await tx`select pg_advisory_xact_lock(hashtextextended(${tenantId+':'+objectId},0))`;
  const [existing]=await tx`select user_id from microsoft_identities where tenant_id=${tenantId} and object_id=${objectId}`;
  if(link&&existing&&existing.user_id!==link.userId)throw fail(409,'SCHOOL_LINK_CONFLICT');
  let userId=existing?.user_id as string|undefined;
  if(link){
   const [account]=await tx`select id,password_hash from users where id=${link.userId} and role='user'
    and not disabled and (not banned or banned_until<=now()) for update`;
   if(!account||hashToken(account.password_hash)!==link.passwordDigest)throw fail(403,'SCHOOL_LINK_INVALID');
   const [alreadyLinked]=await tx`select tenant_id,object_id from microsoft_identities where user_id=${link.userId}`;
   if(alreadyLinked&&(alreadyLinked.tenant_id!==tenantId||alreadyLinked.object_id!==objectId)){
    throw fail(409,'SCHOOL_LINK_CONFLICT');
   }
   if(!alreadyLinked){
    await tx`insert into microsoft_identities(tenant_id,object_id,user_id) values(${tenantId},${objectId},${link.userId})`;
    await tx`delete from sessions where user_id=${link.userId}`;
   }
   userId=link.userId;
  }
  if(!userId){
   await tx`select pg_advisory_xact_lock(1539869213)`;
   const [{count}]=await tx`select count(*)::int as count from users`;
   if(count>=config.MAX_USERS)throw fail(409,'SCHOOL_CAPACITY_REACHED');
   userId=randomUUID();
   const username='szk_'+hashToken(tenantId+':'+objectId).slice(0,20);
   // Reserve a non-deliverable local identifier. Entra claims never assert email ownership.
   const email=`${objectId}@${tenantId}.entra.invalid`;
   await tx`insert into users(id,username,email,password_hash,email_verified,max_projects)
    values(${userId},${username},${email},'microsoft-oidc',true,${config.MAX_PROJECTS})`;
   await tx`insert into microsoft_identities(tenant_id,object_id,user_id) values(${tenantId},${objectId},${userId})`;
  }
  const [active]=await tx`select id from users where id=${userId} and role='user'
   and not disabled and (not banned or banned_until<=now()) for update`;
  if(!active)throw fail(403,'SCHOOL_ACCESS_DENIED');
  await tx`insert into sessions(id,user_id,created_at,expires_at,auth_method)
   values(${hashToken(token)},${userId},now(),now()+interval '8 hours','microsoft')`;
  return userId;
 });
}

export function registerMicrosoftAuth(app:FastifyInstance,settings:MicrosoftConfig,provider:IdentityProvider=microsoftOidc(settings)){
 app.post('/api/auth/microsoft/start',{bodyLimit:1024,config:{rateLimit:{max:15,timeWindow:'15 minutes'}}},async(req,reply)=>{
  const {linkTo}=requestSchema.parse(req.body??{});
  const link=await linkProof(linkTo);
  const flow={state:randomToken(),verifier:randomToken(),nonce:randomToken()};
  const browser=randomToken();
  const url=await provider.authorize(flow).catch(()=>{throw fail(503,'SCHOOL_PROVIDER_UNAVAILABLE');});
  await sql`insert into microsoft_login_attempts(state_hash,browser_hash,verifier,nonce,link_user_id,link_password_digest,expires_at)
   values(${hashToken(flow.state)},${hashToken(browser)},${flow.verifier},${flow.nonce},
    ${link?.userId??null},${link?.passwordDigest??null},now()+interval '10 minutes')`;
  reply.setCookie(browserCookie,browser,{...browserOptions,maxAge:600});
  return {url:url.href};
 });
 app.get(microsoftCallbackPath,{config:{rateLimit:{max:30,timeWindow:'15 minutes'}}},async(req,reply)=>{
  const loginUrl=new URL('/login',settings.callback.origin);
  const redirect=(code?:string)=>{
   if(code)loginUrl.searchParams.set('school',code);
   return reply.redirect(loginUrl.href,303);
  };
  reply.header('Referrer-Policy','no-referrer');
  const callback=new URL(settings.callback);
  if(req.url.length>8192)return redirect('invalid');
  callback.search=req.url.slice(microsoftCallbackPath.length);
  const states=callback.searchParams.getAll('state');
  const browser=req.cookies[browserCookie]??'';
  if(states.length!==1||!tokenPattern.test(states[0])||!tokenPattern.test(browser))return redirect('invalid');
  const state=states[0];
  const [attempt]=await sql`delete from microsoft_login_attempts where state_hash=${hashToken(state)}
   and browser_hash=${hashToken(browser)} and expires_at>now() returning verifier,nonce,link_user_id,link_password_digest`;
  if(!attempt)return redirect('invalid');
  reply.clearCookie(browserCookie,browserOptions);
  if(callback.searchParams.has('error')||callback.searchParams.getAll('code').length!==1)return redirect('denied');
  let identity:SchoolIdentity;
  try{
   identity=await provider.identify(callback,{state,verifier:attempt.verifier,nonce:attempt.nonce});
  }catch(error){
   req.log.warn(safeMicrosoftFailure(error),'Microsoft authorization could not be verified');
   return redirect('denied');
  }
  const token=randomBytes(32).toString('hex');
  try{
   const link=attempt.link_user_id?{userId:attempt.link_user_id,passwordDigest:attempt.link_password_digest}:null;
   const userId=await provisionSchoolSession(identity,link,token);
   await audit(userId,link?'school.identity.link':'school.login').catch(()=>req.log.warn('School login audit could not be recorded'));
   reply.setCookie(sessionCookie,token,{...sessionCookieOptions,maxAge:28800});
   return redirect('ok');
  }catch(error:any){
   if(error?.message==='SCHOOL_LINK_CONFLICT'||error?.code==='23505')return redirect('conflict');
   if(error?.message==='SCHOOL_CAPACITY_REACHED')return redirect('capacity');
   if(error?.statusCode===403)return redirect('denied');
   req.log.error('School session could not be created');
   return redirect('unavailable');
  }
 });
}
