import {FastifyInstance} from 'fastify';
import {db,sql,audit,decrypt} from './db.js';
import {users,sessions,projects,project_members,email_verification_tokens} from './schema.js';
import {eq,and,gt,or,isNotNull,lte,sql as expression} from 'drizzle-orm';
import {randomUUID,randomBytes} from 'node:crypto';
import argon2 from 'argon2';
import {z} from 'zod';
import {config} from './config.js';
import {allowedOrigin,loginIdentifier} from './security.js';
import {exclusive} from './runtime.js';
import {isUserBlocked} from './accountAccess.js';
import {recordFailedLogin} from './securityEventStore.js';
import {resolveProjectAccess} from './projectAccessPolicy.js';
import {acceptedCurrentTerms,CURRENT_TERMS_VERSION} from './terms.js';
import type {ProjectPermission} from './projectPermissions.js';
import {sendVerificationEmail,verificationEmailConfigured} from './email.js';
import {matchingStep} from './totp.js';
import {registerAccountSecurityRoutes} from './accountSecurity.js';
import {validateAvatarDataUrl} from './avatar.js';
import {hashToken,fail,sessionCookie,sessionCookieOptions} from './authTokens.js';
export {hashToken,fail} from './authTokens.js';

async function sendEmailVerification(user:{id:string,email:string,username:string}){
 const token=randomBytes(32).toString('base64url');
 await db.transaction(async tx=>{
  await tx.delete(email_verification_tokens).where(lte(email_verification_tokens.expires_at,new Date()));
  await tx.delete(email_verification_tokens).where(eq(email_verification_tokens.user_id,user.id));
  await tx.insert(email_verification_tokens).values({id:randomUUID(),user_id:user.id,token_hash:hashToken(token),expires_at:new Date(Date.now()+24*60*60*1000)});
 });
 await sendVerificationEmail(user.email,user.username,token);
}
export async function auth(app:FastifyInstance){
 app.decorateRequest('user',null);
 app.addHook('onRequest',async(req:any,reply)=>{
  const origin=req.headers.origin;
  if(req.url.split('?')[0].startsWith('/internal/bot/v1/')){if(origin){app.log.warn('Rejected browser-originated bot API request');throw fail(403,'Bot API requires an internal request');}return;}
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!allowedOrigin(origin,[config.PANEL_ORIGIN,config.LOCAL_ORIGIN])){
   app.log.warn({origin:typeof origin==='string'?origin.slice(0,256):'missing',method:req.method},'Rejected request origin');
   throw fail(403,'Invalid origin');
  }
  const token=req.cookies['__Host-zh'];
  if(token){const available=or(eq(users.banned,false),and(eq(users.banned,true),isNotNull(users.banned_until),lte(users.banned_until,new Date())));const rows=await db.select({user:users}).from(sessions).innerJoin(users,eq(sessions.user_id,users.id)).where(and(eq(sessions.id,hashToken(token)),gt(sessions.expires_at,new Date()),eq(users.disabled,false),available,
   config.ADMIN_TOTP_REQUIRED==='true'?expression`(${users.role} <> 'admin' or ${sessions}.mfa_verified)`:undefined)).limit(1);req.user=rows[0]?.user??null;}
  const route=req.url.split('?')[0];if(req.user&&req.url.startsWith('/api/')&&!['/api/health','/api/theme','/api/me','/api/me/accept-terms','/api/auth/logout','/api/auth/password/request','/api/auth/password/reset'].includes(route)&&req.user.terms_version!==CURRENT_TERMS_VERSION)throw fail(428,'TERMS_ACCEPTANCE_REQUIRED');
  if(req.url.startsWith('/api/')&&!['/api/health','/api/theme','/api/auth/register','/api/auth/login','/api/auth/verify-email','/api/auth/resend-verification','/api/auth/password/request','/api/auth/password/reset'].includes(req.url.split('?')[0])&&!req.user)throw fail(401,'Sign in required');
  reply.header('Cache-Control','no-store');
 });
 registerAccountSecurityRoutes(app);
 const credentials=z.object({email:z.email().max(254).transform(x=>x.toLowerCase()),password:z.string().min(12).max(128)});
 const loginCredentials=z.object({identifier:loginIdentifier.optional(),email:loginIdentifier.optional(),password:z.string().min(12).max(128),otp:z.string().regex(/^\d{6}$/).optional()}).refine(x=>!!(x.identifier||x.email),{path:['identifier'],message:'Login or email is required'}).transform(x=>({identifier:x.identifier??x.email!,password:x.password,otp:x.otp}));
 app.post('/api/auth/register',{config:{rateLimit:{max:5,timeWindow:'1 hour'}}},async(req:any,reply)=>{
  if(config.REGISTRATION_OPEN!=='true')throw fail(403,'Registration closed');
  const body=credentials.extend({username:z.string().regex(/^[a-zA-Z0-9_]{3,24}$/),termsAccepted:z.unknown().optional(),termsVersion:z.unknown().optional()}).parse(req.body);
  if(!acceptedCurrentTerms(body.termsAccepted,body.termsVersion))throw fail(400,'TERMS_ACCEPTANCE_REQUIRED');
  const verificationRequired=config.EMAIL_VERIFICATION_REQUIRED==='true';
  if(verificationRequired&&!verificationEmailConfigured())throw fail(503,'EMAIL_VERIFICATION_UNAVAILABLE');
  const userId=randomUUID();
  await exclusive(async()=>{const [{count}]=await sql`select count(*)::int as count from users`;if(count>=config.MAX_USERS)throw fail(409,'Registration capacity reached');
   const password_hash=await argon2.hash(body.password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
   await db.insert(users).values({id:userId,username:body.username,email:body.email,password_hash,email_verified:!verificationRequired,terms_version:CURRENT_TERMS_VERSION,terms_accepted_at:new Date(),max_projects:config.MAX_PROJECTS});});
  await audit(userId,`terms.accepted:${CURRENT_TERMS_VERSION}`);
  if(verificationRequired){try{await sendEmailVerification({id:userId,email:body.email,username:body.username});}catch(e:any){app.log.warn({code:typeof e?.code==='string'?e.code:'mail_delivery_failed'},'Verification email delivery failed');throw fail(503,'EMAIL_DELIVERY_FAILED');}}
  reply.code(201);return {ok:true,verificationRequired};
 });
 app.post('/api/auth/verify-email',async(req:any)=>{
  const {token}=z.object({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).parse(req.body);
  const userId=await sql.begin(async tx=>{
   const rows=await tx`update email_verification_tokens set used_at=now() where token_hash=${hashToken(token)} and used_at is null and expires_at>now() returning user_id`;
   if(!rows.length)return null;
   const id=String(rows[0].user_id);await tx`update users set email_verified=true where id=${id}`;await tx`delete from email_verification_tokens where user_id=${id}`;return id;
  });
  if(!userId)throw fail(400,'EMAIL_VERIFICATION_LINK_INVALID');
  await audit(userId,'email.verify');return {ok:true};
 });
 app.post('/api/auth/resend-verification',{config:{rateLimit:{max:3,timeWindow:'1 hour',keyGenerator:(req:any)=>req.ip+':'+hashToken(String(req.body?.identifier??req.body?.email??'').trim().toLowerCase().slice(0,254))}},handler:async(req:any)=>{
  const body=loginCredentials.parse(req.body);const [u]=await db.select().from(users).where(or(eq(users.email,body.identifier.toLowerCase()),eq(users.username,body.identifier))).limit(1);
  const fallback='$argon2id$v=19$m=19456,t=2,p=1$N2UyNGE5MzM0NTI4NDZjZQ$M3DtbcLRHwLfOyHUeyvsoOtH1A';
  const ok=await argon2.verify(u?.password_hash??fallback,body.password).catch(()=>false);
  if(u&&ok&&!u.email_verified&&verificationEmailConfigured())try{await sendEmailVerification({id:u.id,email:u.email,username:u.username});}catch(e:any){app.log.warn({code:typeof e?.code==='string'?e.code:'mail_delivery_failed'},'Verification email resend failed');}
  return {ok:true};
 }});
 app.post('/api/auth/login',{config:{rateLimit:{max:10,timeWindow:'15 minutes',hook:'preHandler',keyGenerator:(req:any)=>req.ip+':'+hashToken(String(req.body?.identifier??req.body?.email??'').trim().toLowerCase().slice(0,254))}}},async(req:any,reply)=>{
  const body=loginCredentials.parse(req.body);const [u]=await db.select().from(users).where(or(eq(users.email,body.identifier.toLowerCase()),eq(users.username,body.identifier))).limit(1);
  const fallback='$argon2id$v=19$m=19456,t=2,p=1$N2UyNGE5MzM0NTI4NDZjZQ$M3DtbcLRHwLfOyHUeyvsoOtZwuRXIm73EcW/+bSmH1A';
  const ok=await argon2.verify(u?.password_hash??fallback,body.password).catch(()=>false);
  if(!u||!ok||isUserBlocked({disabled:u.disabled,banned:u.banned,bannedUntil:u.banned_until})){await recordFailedLogin('host').catch(()=>app.log.warn('Failed login event could not be persisted'));throw fail(401,'Invalid credentials');}
  if(!u.email_verified)throw fail(403,'EMAIL_NOT_VERIFIED');
  const token=randomBytes(32).toString('hex');
  // A concurrent reset must either revoke this session or prevent its creation.
  const created=await sql.begin(async tx=>{
   const [account]=await tx`select id,role from users where id=${u.id}
    and password_hash=${u.password_hash} and email_verified and not disabled
    and (not banned or banned_until<=now()) for update`;
   if(!account)return false;
   let verified=false;
   if(account.role==='admin'){
    const [credential]=await tx`select encrypted_key from admin_totp where user_id=${u.id}`;
    if(!credential&&config.ADMIN_TOTP_REQUIRED==='true')throw fail(403,'ADMIN_TOTP_SETUP_REQUIRED');
    if(credential){
     if(!body.otp)throw fail(403,'ADMIN_TOTP_REQUIRED');
     const step=matchingStep(Buffer.from(decrypt(credential.encrypted_key),'hex'),body.otp);
     if(step===null)throw fail(401,'ADMIN_TOTP_INVALID');
     const [updated]=await tx`update admin_totp set last_used_step=${step} where user_id=${u.id}
      and (last_used_step is null or last_used_step<${step}) returning user_id`;
     if(!updated)throw fail(401,'ADMIN_TOTP_INVALID');
     verified=true;
    }
   }
   await tx`insert into sessions(id,user_id,created_at,expires_at,mfa_verified)
    values(${hashToken(token)},${u.id},now(),now()+interval '24 hours',${verified})`;
   return true;
  });
  if(!created)throw fail(401,'Invalid credentials');
  reply.setCookie(sessionCookie,token,{...sessionCookieOptions,maxAge:86400});await audit(u.id,'login');return {ok:true};
 });
 app.post('/api/auth/logout',async(req:any,reply)=>{await db.delete(sessions).where(eq(sessions.id,hashToken(req.cookies['__Host-zh']??'')));reply.clearCookie('__Host-zh',{path:'/',secure:true,httpOnly:true,sameSite:'strict'});return {ok:true};});
 app.get('/api/me',async(req:any)=>{const {password_hash,...u}=req.user;return {...u,storage_quota_mb:config.USER_STORAGE_MB};});
 app.post('/api/me/accept-terms',async(req:any)=>{const {termsVersion}=z.object({termsVersion:z.string().max(32)}).parse(req.body);if(termsVersion!==CURRENT_TERMS_VERSION)throw fail(400,'TERMS_VERSION_OUTDATED');await db.update(users).set({terms_version:CURRENT_TERMS_VERSION,terms_accepted_at:new Date()}).where(eq(users.id,req.user.id));await audit(req.user.id,`terms.accepted:${CURRENT_TERMS_VERSION}`);return {ok:true,termsVersion:CURRENT_TERMS_VERSION};});
 app.put('/api/me/avatar',{config:{rateLimit:{max:12,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any)=>{
  const {avatar}=z.object({avatar:z.string().max(700000)}).parse(req.body);
  const checked=validateAvatarDataUrl(avatar);
  await db.update(users).set({avatar_data:checked}).where(eq(users.id,req.user.id));
  await audit(req.user.id,'account.avatar.update');
  return {ok:true,avatar_data:checked};
 });
 app.delete('/api/me/avatar',{config:{rateLimit:{max:12,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any)=>{
  await db.update(users).set({avatar_data:null}).where(eq(users.id,req.user.id));
  await audit(req.user.id,'account.avatar.remove');
  return {ok:true};
 });
}
async function projectAccess(req:any,permission?:ProjectPermission,managementOnly=false){
 const [active]=await db.select({disabled:users.disabled}).from(users).where(eq(users.id,req.user.id));if(!active||active.disabled)throw fail(401,'Account disabled');
 const id=z.uuid().parse(req.params.id),[p]=await db.select().from(projects).where(eq(projects.id,id)).limit(1);
 if(!p||(!managementOnly&&['creating','provision_failed','deleting'].includes(p.status)))throw fail(404,'Project not found');
 const isOwner=p.user_id===req.user.id,isAdmin=req.user.role==='admin';
 if(managementOnly&&!isOwner&&!isAdmin)throw fail(404,'Project not found');
 let membershipPermissions:unknown|null=null;
 if(!isOwner&&!isAdmin){const [membership]=await db.select({permissions:project_members.permissions}).from(project_members).where(and(eq(project_members.project_id,id),eq(project_members.user_id,req.user.id))).limit(1);membershipPermissions=membership?.permissions??null;}
 const access=resolveProjectAccess({project:p,actorId:req.user.id,actorRole:req.user.role,membershipPermissions},permission);
 if(!access)throw fail(404,'Project not found');
 req.projectAccess={is_owner:access.isOwner,permissions:access.permissions};
 return p;
}
export async function owned(req:any,permission?:ProjectPermission){return projectAccess(req,permission);}
export async function ownedForManagement(req:any){return projectAccess(req,undefined,true);}
export function admin(req:any){if(req.user.role!=='admin')throw fail(403,'Admin required');}
