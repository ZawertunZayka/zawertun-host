import type {FastifyInstance} from 'fastify';
import type {Sql} from 'postgres';
import {z} from 'zod';
import {fail} from './authTokens.js';
import {storage} from './storage.js';
import {physicalCapacitySnapshot} from './projectRequestCore.js';
import {ProjectRequestStore,listInput,requestInput,reviewInput,type RequestConfiguration} from './projectRequests.js';

function actor(req:any){if(!req.user?.id)throw fail(401,'Sign in required');return req.user;}
function administrator(req:any){const user=actor(req);if(user.role!=='admin')throw fail(403,'Admin required');return user;}
function validated<T>(schema:z.ZodType<T>,input:unknown):T{const result=schema.safeParse(input);if(!result.success)throw fail(400,'PROJECT_REQUEST_INVALID');return result.data;}
function id(req:any){return validated(z.uuid(),req.params?.id);}

/** Registered inside the existing authenticated/CSRF/TOTP-protected application. */
export function registerProjectRequestsApi(app:FastifyInstance,connection:Sql,configuration:RequestConfiguration,physicalReader=()=>storage({op:'host-usage'})){
 const store=new ProjectRequestStore(connection,configuration);
 app.get('/api/project-requests',async(req:any)=>store.list(actor(req).id,validated(listInput,req.query)));
 app.post('/api/project-requests',{config:{rateLimit:{max:10,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any,reply)=>{
  const result=await store.create(actor(req).id,validated(requestInput,req.body));
  reply.code(result.replayed?200:201);return {request:result.request};
 });
 app.post('/api/project-requests/:id/cancel',async(req:any)=>({request:await store.cancel(actor(req).id,id(req))}));
 app.post('/api/project-requests/notifications/read',async(req:any)=>{
  const user=actor(req),{ids}=validated(z.object({ids:z.array(z.uuid()).max(50)}).strict(),req.body);
  await store.readNotifications(user.id,ids);return {ok:true};
 });
 app.get('/api/admin/project-requests',async(req:any)=>{administrator(req);return store.list(null,validated(listInput,req.query));});
 app.post('/api/admin/project-requests/:id/review',{config:{rateLimit:{max:30,timeWindow:'1 minute',hook:'preHandler'}}},async(req:any)=>{
  const user=administrator(req),requestId=id(req),input=validated(reviewInput,req.body);
  // The trusted broker observation is obtained BEFORE the DB transaction. It
  // never authorizes disk allocation; the broker still enforces the final cap.
  const physical=input.status==='approved'?physicalCapacitySnapshot(await physicalReader().catch(()=>null)):null;
  return store.review(user.id,requestId,input,physical);
 });
 return store;
}
