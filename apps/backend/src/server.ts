import {config} from './config.js';
import {registerErrorHandler} from './errors.js';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import {registerRequestBudgets} from './requestBudgets.js';
import {maintainPlatformData} from './maintenance.js';
import {registerPublicApi} from './publicApi.js';
import {auth} from './auth.js';
import {routes} from './routes.js';
import {migrate,sql,ensureAdminMariaDb,ensureAdminPostgres} from './db.js';
import {reloadProxy} from './runtime.js';
import {recoverProvisioning} from './projectProvisioning.js';
import {storage} from './storage.js';
import {registerBotApi} from './botApiRuntime.js';
import {ensureSkarbnikEventTable,importSkarbnikSecurityEvents} from './securityEventStore.js';
const app=Fastify({logger:{level:'info',redact:['req.headers.cookie','req.headers.authorization','res.headers.set-cookie']},disableRequestLogging:true,bodyLimit:64*1024,requestTimeout:60000,trustProxy:(_address,hop)=>hop===0});
await app.register(cookie);await app.register(rateLimit,{max:300,timeWindow:'1 minute',hook:'preHandler',keyGenerator:(req:any)=>req.user?.id?`user:${req.user.id}`:`ip:${req.ip}`,errorResponseBuilder:(_req:any,context:any)=>({error:'RATE_LIMIT',retryAfter:context.ttlInSeconds})});await app.register(websocket,{options:{maxPayload:16384}});
registerErrorHandler(app);
registerRequestBudgets(app);
{const hello=await storage({op:'health'});if(hello.maintenance===true||hello.ok!==true||(hello.storage_mode??'project')!==config.STORAGE_MODE||(config.STORAGE_MODE==='account'&&hello.account_quota_mb!==config.USER_STORAGE_MB))throw new Error('Storage broker policy mismatch');}
await migrate();await ensureAdminMariaDb();await ensureAdminPostgres();await ensureSkarbnikEventTable();await auth(app);registerPublicApi(app);await routes(app);await registerBotApi(app);await app.listen({host:'0.0.0.0',port:3000});
const recover=()=>recoverProvisioning(projectId=>app.log.warn({projectId},'Project provisioning cleanup pending'));
async function reconcileInitialProxy(){
 try{await reloadProxy();}
 catch{
  app.log.warn('Proxy reload pending; retrying when Caddy is ready');
  setTimeout(()=>void reconcileInitialProxy(),5000).unref();
 }
}
setTimeout(async()=>{
 await recover().catch(()=>app.log.warn('Project provisioning recovery unavailable'));
 await reconcileInitialProxy();
},5000).unref();
setInterval(()=>recover().catch(()=>app.log.warn('Project provisioning recovery unavailable')),300000).unref();
setInterval(()=>storage({op:'expire-archives'}).catch(()=>app.log.warn('Archive retention cleanup failed')),3600000).unref();
setInterval(()=>{
 void sql`delete from sessions where expires_at<now()`.catch(()=>{});
 void sql`delete from microsoft_login_attempts where expires_at<now()`.catch(()=>{});
 void sql`delete from password_reset_tokens where expires_at<now()`.catch(()=>{});
},3600000).unref();
setInterval(()=>importSkarbnikSecurityEvents().catch(()=>app.log.warn('Skarbnik security event import failed')),10000).unref();

setInterval(()=>maintainPlatformData().catch(()=>app.log.warn('Platform retention cleanup failed')),60000).unref();
