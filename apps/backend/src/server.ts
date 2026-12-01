import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import {auth} from './auth.js';
import {routes} from './routes.js';
import {migrate,sql,ensureAdminMariaDb,ensureAdminPostgres} from './db.js';
import {reloadProxy} from './runtime.js';
import {recoverProvisioning} from './projectProvisioning.js';
import {storage} from './storage.js';
import {registerBotApi} from './botApiRuntime.js';
import {ensureSkarbnikEventTable,importSkarbnikSecurityEvents} from './securityEventStore.js';
const app=Fastify({logger:{level:'info',redact:['req.headers.cookie','req.headers.authorization','res.headers.set-cookie']},disableRequestLogging:true,bodyLimit:29*1024*1024,trustProxy:(_address,hop)=>hop===0});
await app.register(cookie);await app.register(rateLimit,{max:300,timeWindow:'1 minute',hook:'preHandler',keyGenerator:(req:any)=>req.user?.id?`user:${req.user.id}`:`ip:${req.ip}`,errorResponseBuilder:(_req:any,context:any)=>({error:'RATE_LIMIT',retryAfter:context.ttlInSeconds})});await app.register(websocket,{options:{maxPayload:16384}});
app.setErrorHandler((err:any,req,reply)=>{const code=err.code??err.cause?.code;const status=err.name==='ZodError'?400:code==='23505'?409:err.statusCode??500;if(status>=500)app.log.error({code:err.code,name:err.name},'Request failed');reply.code(status).send({error:status>=500?'Operation failed; check platform health':code==='23505'?'Name already in use':err.name==='ZodError'?'Invalid input':err.message});});
await migrate();await ensureAdminMariaDb();await ensureAdminPostgres();await ensureSkarbnikEventTable();await auth(app);await routes(app);await registerBotApi(app);await app.listen({host:'0.0.0.0',port:3000});
const recover=()=>recoverProvisioning(projectId=>app.log.warn({projectId},'Project provisioning cleanup pending'));
setTimeout(async()=>{
 await recover().catch(()=>app.log.warn('Project provisioning recovery unavailable'));
 await reloadProxy().catch(()=>app.log.warn('Proxy reload pending'));
},5000).unref();
setInterval(()=>recover().catch(()=>app.log.warn('Project provisioning recovery unavailable')),300000).unref();
setInterval(()=>storage({op:'expire-archives'}).catch(()=>app.log.warn('Archive retention cleanup failed')),3600000).unref();
setInterval(()=>{
 void sql`delete from sessions where expires_at<now()`.catch(()=>{});
 void sql`delete from microsoft_login_attempts where expires_at<now()`.catch(()=>{});
 void sql`delete from password_reset_tokens where expires_at<now()`.catch(()=>{});
},3600000).unref();
setInterval(()=>importSkarbnikSecurityEvents().catch(()=>app.log.warn('Skarbnik security event import failed')),10000).unref();
