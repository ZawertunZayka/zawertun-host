import {FastifyInstance} from 'fastify';
import {db,sql,audit} from './db.js';
import {users,sessions,projects} from './schema.js';
import {eq,and,gt,or,isNotNull,lte} from 'drizzle-orm';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import argon2 from 'argon2';
import {z} from 'zod';
import {config} from './config.js';
import {allowedOrigin,loginIdentifier} from './security.js';
import {exclusive} from './runtime.js';
import {isUserBlocked} from './accountAccess.js';
import {recordFailedLogin} from './securityEventStore.js';
export const hashToken=(s:string)=>createHash('sha256').update(s).digest('hex');
export const fail=(statusCode:number,message:string)=>Object.assign(new Error(message),{statusCode});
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
  if(token){const available=or(eq(users.banned,false),and(eq(users.banned,true),isNotNull(users.banned_until),lte(users.banned_until,new Date())));const rows=await db.select({user:users}).from(sessions).innerJoin(users,eq(sessions.user_id,users.id)).where(and(eq(sessions.id,hashToken(token)),gt(sessions.expires_at,new Date()),eq(users.disabled,false),available)).limit(1);req.user=rows[0]?.user??null;}
  if(req.url.startsWith('/api/')&&!['/api/health','/api/auth/register','/api/auth/login'].includes(req.url.split('?')[0])&&!req.user)throw fail(401,'Sign in required');
  reply.header('Cache-Control','no-store');
 });
 const credentials=z.object({email:z.email().max(254).transform(x=>x.toLowerCase()),password:z.string().min(12).max(128)});
 const loginCredentials=z.object({identifier:loginIdentifier.optional(),email:loginIdentifier.optional(),password:z.string().min(12).max(128)}).refine(x=>!!(x.identifier||x.email),{path:['identifier'],message:'Login or email is required'}).transform(x=>({identifier:x.identifier??x.email!,password:x.password}));
 app.post('/api/auth/register',{config:{rateLimit:{max:5,timeWindow:'1 hour'}}},async(req:any,reply)=>{
  if(config.REGISTRATION_OPEN!=='true')throw fail(403,'Registration closed');
  const body=credentials.extend({username:z.string().regex(/^[a-zA-Z0-9_]{3,24}$/)}).parse(req.body);
  await exclusive(async()=>{const [{count}]=await sql`select count(*)::int as count from users`;if(count>=config.MAX_USERS)throw fail(409,'Registration capacity reached');
   const password_hash=await argon2.hash(body.password,{type:argon2.argon2id,memoryCost:19456,timeCost:2,parallelism:1});
   await db.insert(users).values({id:randomUUID(),username:body.username,email:body.email,password_hash,max_projects:config.MAX_PROJECTS});});
  reply.code(201);return {ok:true};
 });
 app.post('/api/auth/login',{config:{rateLimit:{max:10,timeWindow:'15 minutes',hook:'preHandler',keyGenerator:(req:any)=>req.ip+':'+hashToken(String(req.body?.identifier??req.body?.email??'').trim().toLowerCase().slice(0,254))}}},async(req:any,reply)=>{
  const body=loginCredentials.parse(req.body);const [u]=await db.select().from(users).where(or(eq(users.email,body.identifier.toLowerCase()),eq(users.username,body.identifier))).limit(1);
  const fallback='$argon2id$v=19$m=19456,t=2,p=1$N2UyNGE5MzM0NTI4NDZjZQ$M3DtbcLRHwLfOyHUeyvsoOtZwuRXIm73EcW/+bSmH1A';
  const ok=await argon2.verify(u?.password_hash??fallback,body.password).catch(()=>false);
  if(!u||!ok||isUserBlocked({disabled:u.disabled,banned:u.banned,bannedUntil:u.banned_until})){await recordFailedLogin('host').catch(()=>app.log.warn('Failed login event could not be persisted'));throw fail(401,'Invalid credentials');}
  const token=randomBytes(32).toString('hex');await db.insert(sessions).values({id:hashToken(token),user_id:u.id,expires_at:new Date(Date.now()+86400000)});
  reply.setCookie('__Host-zh',token,{path:'/',httpOnly:true,secure:true,sameSite:'strict',maxAge:86400});await audit(u.id,'login');return {ok:true};
 });
 app.post('/api/auth/logout',async(req:any,reply)=>{await db.delete(sessions).where(eq(sessions.id,hashToken(req.cookies['__Host-zh']??'')));reply.clearCookie('__Host-zh',{path:'/',secure:true,httpOnly:true,sameSite:'strict'});return {ok:true};});
 app.get('/api/me',async(req:any)=>{const {password_hash,...u}=req.user;return {...u,storage_quota_mb:config.USER_STORAGE_MB};});
}
export async function owned(req:any){const [active]=await db.select({disabled:users.disabled}).from(users).where(eq(users.id,req.user.id));if(!active||active.disabled)throw fail(401,'Account disabled');const id=z.uuid().parse(req.params.id);const [p]=await db.select().from(projects).where(eq(projects.id,id));if(!p||(p.user_id!==req.user.id&&req.user.role!=='admin'))throw fail(404,'Project not found');return p;}
export function admin(req:any){if(req.user.role!=='admin')throw fail(403,'Admin required');}
