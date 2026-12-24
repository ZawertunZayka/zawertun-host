import {FastifyInstance} from 'fastify';
import {db,sql,audit,decrypt} from './db.js';
import {users,sessions,projects,project_members,email_verification_tokens} from './schema.js';
import {eq,and,gt,or,isNotNull,lte,sql as expression} from 'drizzle-orm';
import {randomUUID,randomBytes} from 'node:crypto';
import {hashPassword,verifyPassword} from './passwords.js';
import {z} from 'zod';
import {net2ftpPublicRoutes} from './net2ftpLogin.js';
import {config,microsoftConfig,net2FtpEnabled} from './config.js';
import {isSchoolEmail,schoolDomain,microsoftCallbackPath} from './schoolAuthConfig.js';
import {registerMicrosoftAuth,type IdentityProvider} from './microsoftAuth.js';
import {accountUsername,allowedOrigin,loginIdentifier} from './security.js';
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

async function sendEmailVerification(user:{id:string,email:string,username:string},deliver=sendVerificationEmail){
 const token=randomBytes(32).toString('base64url');
 await db.transaction(async tx=>{
  await tx.delete(email_verification_tokens).where(lte(email_verification_tokens.expires_at,new Date()));
  await tx.delete(email_verification_tokens).where(eq(email_verification_tokens.user_id,user.id));
  await tx.insert(email_verification_tokens).values({id:randomUUID(),user_id:user.id,token_hash:hashToken(token),expires_at:new Date(Date.now()+24*60*60*1000)});
 });
 await deliver(user.email,user.username,token);
}
const commonPublicRoutes=new Set([
 ...(net2FtpEnabled?net2ftpPublicRoutes:[]),
 '/api/public/status','/api/public/abuse','/api/health','/api/theme','/api/auth/options','/api/auth/login','/api/auth/emergency',
 '/api/auth/register','/api/auth/verify-email','/api/auth/resend-verification',
 '/api/auth/password/request','/api/auth/password/reset','/api/auth/microsoft/start',
 '/api/auth/microsoft/admin-totp/setup','/api/auth/microsoft/admin-totp/verify',microsoftCallbackPath,
]);
const oldPasswordFallback='$argon2id$v=19$m=19456,t=2,p=1$N2UyNGE5MzM0NTI4NDZjZQ$M3DtbcLRHwLfOyHUeyvsoOtZwuRXIm73EcW/+bSmH1A';

export async function authenticatedUser(token:string){
 const available=or(eq(users.banned,false),and(eq(users.banned,true),isNotNull(users.banned_until),lte(users.banned_until,new Date())));
 const breakglass=expression`(${users.role}='admin' and ${sessions}.auth_method='breakglass' and ${sessions}.mfa_verified)`;
 const policy=config.AUTH_MODE==='microsoft'
  ?or(breakglass,expression`((${users.role}='user' or (${users.role}='admin' and ${sessions}.mfa_verified)) and ${sessions}.auth_method='microsoft'
    and exists(select 1 from microsoft_identities identity where identity.user_id=${users.id}
      and identity.tenant_id=${microsoftConfig!.tenantId}))`)
  :config.AUTH_MODE==='school_email'
   ?or(breakglass,expression`(${users.role}='user' and ${sessions}.auth_method='local'
     and ${users}.school_email_verified_at is not null and split_part(lower(${users.email}),'@',2)=${schoolDomain})`)
   :config.ADMIN_TOTP_REQUIRED==='true'?expression`(${users.role}<>'admin' or ${sessions}.mfa_verified)`:undefined;
 const [result]=await db.select({user:users}).from(sessions).innerJoin(users,eq(sessions.user_id,users.id))
  .where(and(eq(sessions.id,hashToken(token)),gt(sessions.expires_at,new Date()),eq(users.disabled,false),available,policy)).limit(1);
 return result?.user??null;
}

export async function auth(app:FastifyInstance,microsoftProvider?:IdentityProvider,verificationSender=sendVerificationEmail){
 app.decorateRequest('user',null);
 app.addHook('onRequest',async(req:any,reply)=>{
  const origin=req.headers.origin;
  if(req.url.split('?')[0].startsWith('/internal/bot/v1/')){if(origin){app.log.warn('Rejected browser-originated bot API request');throw fail(403,'Bot API requires an internal request');}return;}
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!allowedOrigin(origin,[config.PANEL_ORIGIN,config.LOCAL_ORIGIN])){
   app.log.warn({origin:typeof origin==='string'?origin.slice(0,256):'missing',method:req.method},'Rejected request origin');
   throw fail(403,'Invalid origin');
  }
  const route=req.url.split('?')[0];
  const token=req.cookies[sessionCookie];
  if(token&&!commonPublicRoutes.has(route))req.user=await authenticatedUser(token);
  if(req.user&&route.startsWith('/api/')&&!['/api/me','/api/me/accept-terms','/api/auth/logout'].includes(route)&&req.user.terms_version!==CURRENT_TERMS_VERSION)throw fail(428,'TERMS_ACCEPTANCE_REQUIRED');
  if(route.startsWith('/api/')&&!commonPublicRoutes.has(route)&&!req.user)throw fail(401,'Sign in required');
  reply.header('Cache-Control','no-store');
 });
 registerAccountSecurityRoutes(app);
 if(microsoftConfig)registerMicrosoftAuth(app,microsoftConfig,microsoftProvider);
 app.get('/api/auth/options',async()=>({
  ...(net2FtpEnabled?{net2ftp:true}:{}),
  mode:config.AUTH_MODE,
  registrationOpen:config.AUTH_MODE==='school_email'&&config.REGISTRATION_OPEN==='true',
  schoolDomain,
 }));

 const credentials=z.object({email:z.email().max(254).transform(x=>x.toLowerCase()),password:z.string().min(12).max(128)});
 const loginCredentials=z.object({identifier:loginIdentifier.optional(),email:loginIdentifier.optional(),password:z.string().min(12).max(128),otp:z.string().regex(/^\d{6}$/).optional()}).refine(x=>!!(x.identifier||x.email),{path:['identifier'],message:'Login or email is required'}).transform(x=>({identifier:x.identifier??x.email!,password:x.password,otp:x.otp}));
 app.post('/api/auth/register',{config:{rateLimit:{max:5,timeWindow:'1 hour'}}},async(req:any,reply)=>{
  if(config.AUTH_MODE!=='school_email'||config.REGISTRATION_OPEN!=='true')throw fail(403,'Registration closed');
  const body=credentials.extend({username:accountUsername,termsAccepted:z.unknown().optional(),termsVersion:z.unknown().optional()}).parse(req.body);
  if(!acceptedCurrentTerms(body.termsAccepted,body.termsVersion))throw fail(400,'TERMS_ACCEPTANCE_REQUIRED');
  if(!isSchoolEmail(body.email))throw fail(400,'SCHOOL_EMAIL_REQUIRED');
  if(!verificationEmailConfigured())throw fail(503,'EMAIL_VERIFICATION_UNAVAILABLE');
  const userId=randomUUID();
  // Hash before entering the shared account-capacity transaction. Microsoft
  // and email admission must serialize across processes, not just this backend.
  const password_hash=await hashPassword(body.password);
  await sql.begin(async tx=>{
   await tx`select pg_advisory_xact_lock(1539869213)`;
   const [{count}]=await tx`select count(*)::int as count from users`;
   if(count>=config.MAX_USERS)throw fail(409,'Registration capacity reached');
   await tx`insert into users(id,username,email,password_hash,email_verified,terms_version,terms_accepted_at,max_projects)
    values(${userId},${body.username},${body.email},${password_hash},false,${CURRENT_TERMS_VERSION},now(),${config.MAX_PROJECTS})`;
  });
  await audit(userId,`terms.accepted:${CURRENT_TERMS_VERSION}`);
  try{await sendEmailVerification({id:userId,email:body.email,username:body.username},verificationSender);}
  catch{app.log.warn('Verification email delivery failed');throw fail(503,'EMAIL_DELIVERY_FAILED');}
  reply.code(201);return {ok:true,verificationRequired:true};
 });
 app.post('/api/auth/verify-email',{bodyLimit:1024,config:{rateLimit:{max:15,timeWindow:'15 minutes'}}},async(req:any)=>{
  if(config.AUTH_MODE==='microsoft')throw fail(403,'SCHOOL_MICROSOFT_REQUIRED');
  const {token}=z.object({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).parse(req.body);
  const userId=await sql.begin(async tx=>{
   const rows=await tx`update email_verification_tokens set used_at=now() where token_hash=${hashToken(token)} and used_at is null and expires_at>now() returning user_id`;
   if(!rows.length)return null;
   const id=String(rows[0].user_id);
   const [verified]=await tx`update users set email_verified=true,school_email_verified_at=case
    when split_part(lower(email),'@',2)=${schoolDomain} and role='user' then now() else school_email_verified_at end
    where id=${id} and (${config.AUTH_MODE}<>'school_email' or
     (split_part(lower(email),'@',2)=${schoolDomain} and role='user')) returning id`;
   if(!verified)return null;
   await tx`delete from email_verification_tokens where user_id=${id}`;
   return id;
  });
  if(!userId)throw fail(400,'EMAIL_VERIFICATION_LINK_INVALID');
  await audit(userId,'email.verify');return {ok:true};
 });
 app.post('/api/auth/resend-verification',{bodyLimit:2048,config:{rateLimit:{max:5,timeWindow:'1 hour'}}},async(req)=>{
  if(config.AUTH_MODE==='microsoft')throw fail(403,'SCHOOL_MICROSOFT_REQUIRED');
  const body=loginCredentials.parse(req.body);
  const [u]=await sql`select id,email,username,password_hash,email_verified,school_email_verified_at
   from users where (email=${body.identifier.toLowerCase()} or username=${body.identifier})
   and role='user' and not disabled and (not banned or banned_until<=now()) limit 1`;
  const ok=await verifyPassword(u?.password_hash??oldPasswordFallback,body.password);
  if(u&&ok&&verificationEmailConfigured()){
   const needsEmail=config.AUTH_MODE==='school_email'
    ?isSchoolEmail(u.email)&&!u.school_email_verified_at:!u.email_verified;
   if(needsEmail){
    try{await sendEmailVerification({id:u.id,email:u.email,username:u.username},verificationSender);}
    catch{app.log.warn('Verification email resend failed');}
   }
  }
  return {ok:true};
 });
 const loginOptions={bodyLimit:2048,config:{rateLimit:{max:10,timeWindow:'15 minutes'}}};
 for(const [path,emergency] of [['/api/auth/login',false],['/api/auth/emergency',true]] as const){
 app.post(path,loginOptions,async(req,reply)=>{
  if(!emergency&&config.AUTH_MODE==='microsoft')throw fail(403,'SCHOOL_MICROSOFT_REQUIRED');
  const body=loginCredentials.parse(req.body);
  const roles=emergency?eq(users.role,'admin'):config.AUTH_MODE==='school_email'?eq(users.role,'user'):undefined;
  const [u]=await db.select().from(users).where(and(roles,or(eq(users.email,body.identifier.toLowerCase()),eq(users.username,body.identifier)))).limit(1);
  const ok=await verifyPassword(u?.password_hash??oldPasswordFallback,body.password);
  if(!u||!ok||isUserBlocked({disabled:u.disabled,banned:u.banned,bannedUntil:u.banned_until})){await recordFailedLogin('host').catch(()=>app.log.warn('Failed login event could not be persisted'));throw fail(401,'Invalid credentials');}
  if(!emergency&&config.AUTH_MODE==='school_email'&&!isSchoolEmail(u.email))throw fail(403,'SCHOOL_EMAIL_REQUIRED');
  if(!u.email_verified)throw fail(403,'EMAIL_NOT_VERIFIED');
  const token=randomBytes(32).toString('hex');
  // A concurrent reset must either revoke this session or prevent its creation.
  const created=await sql.begin(async tx=>{
   const [account]=await tx`select id,role,school_email_verified_at from users where id=${u.id}
    and password_hash=${u.password_hash} and email_verified and not disabled
    and (not banned or banned_until<=now()) for update`;
   if(!account||(emergency&&account.role!=='admin'))return false;
   if(!emergency&&config.AUTH_MODE==='school_email'){
    if(account.role!=='user')return false;
    if(!account.school_email_verified_at)throw fail(403,'EMAIL_NOT_VERIFIED');
   }
   let verified=false;
   if(account.role==='admin'){
    const [credential]=await tx`select encrypted_key from admin_totp where user_id=${u.id}`;
    if(!credential&&(emergency||config.ADMIN_TOTP_REQUIRED==='true'))throw fail(403,'ADMIN_TOTP_SETUP_REQUIRED');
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
   await tx`insert into sessions(id,user_id,created_at,expires_at,mfa_verified,auth_method)
    values(${hashToken(token)},${u.id},now(),now()+interval '24 hours',${verified},${emergency?'breakglass':'local'})`;
   return true;
  });
  if(!created)throw fail(401,'Invalid credentials');
  reply.setCookie(sessionCookie,token,{...sessionCookieOptions,maxAge:86400});await audit(u.id,emergency?'admin.emergency.login':'login');return {ok:true};
 });
 }
 app.post('/api/auth/logout',async(req:any,reply)=>{await db.delete(sessions).where(eq(sessions.id,hashToken(req.cookies['__Host-zh']??'')));reply.clearCookie('__Host-zh',{path:'/',secure:true,httpOnly:true,sameSite:'strict'});return {ok:true};});
 app.get('/api/me',async(req:any)=>{const {password_hash,...u}=req.user;return {...u,email:u.email.endsWith('.entra.invalid')?null:u.email,wordpress_enabled:config.WORDPRESS_ENABLED==='true',storage_mode:config.STORAGE_MODE,storage_quota_mb:config.USER_STORAGE_MB,project_storage_cap_mb:config.PROJECT_STORAGE_MB};});
 app.post('/api/me/accept-terms',async(req:any)=>{
  const {termsVersion}=z.object({termsVersion:z.string().max(32)}).parse(req.body);
  if(termsVersion!==CURRENT_TERMS_VERSION)throw fail(400,'TERMS_VERSION_OUTDATED');
  await sql.begin(async tx=>{
   const [accepted]=await tx`update users set terms_version=${CURRENT_TERMS_VERSION},terms_accepted_at=now()
    where id=${req.user.id} and terms_version is distinct from ${CURRENT_TERMS_VERSION} returning id`;
   if(accepted)await tx`insert into audit_logs(id,user_id,action)
    values(${randomUUID()},${req.user.id},${'terms.accepted:'+CURRENT_TERMS_VERSION})`;
  });
  return {ok:true,termsVersion:CURRENT_TERMS_VERSION};
 });
 app.put('/api/me/avatar',{bodyLimit:800*1024,config:{rateLimit:{max:12,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any)=>{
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
