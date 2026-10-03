import {FastifyPluginAsync} from 'fastify';
import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';

type SafeProject={slug:string;runtime:string;status:string};
type SafeUser={id:string;username:string;role:string;disabled:boolean;banned:boolean;bannedUntil:Date|null;projects:SafeProject[]};
type SecurityBatch={source:'host'|'skarbnik';windowStart:string;attemptCount:number;ids:string[]};
type SupportMessage={conversationId:string;messageId:string;username:string;body:string;createdAt:Date};
type SupportThread={conversationId:string;username:string;status:'open'|'closed';updatedAt:Date;lastMessage:string};
export type BotApiDependencies={
 secret:string;
 listUsers:(query?:string)=>Promise<SafeUser[]>;
 banUser:(id:string,until:Date|null,reason:string|undefined,key:string)=>Promise<{stoppedProjects:number;failures:string[]}>;
 unbanUser:(id:string,key:string)=>Promise<unknown>;
 setRole:(id:string,role:'admin'|'user',key:string)=>Promise<unknown>;
 status:()=>Promise<{users:number;projects:number;running:number;stopped:number}>;
 pendingEvents:(limit:number)=>Promise<SecurityBatch[]>;
 ackEvents:(ids:string[])=>Promise<{acknowledged:number}>;
 pendingSupport:(limit:number)=>Promise<SupportMessage[]>;
 ackSupport:(ids:string[])=>Promise<{acknowledged:number}>;
 supportInbox:(limit:number)=>Promise<SupportThread[]>;
 replySupport:(conversationId:string,body:string)=>Promise<{ok:boolean;username:string}>;
 resolveSupport:(conversationId:string)=>Promise<{ok:boolean;username:string}>;
};
const root='/internal/bot/v1';
const uuid=z.uuid();
function authorized(header:string|undefined,secret:string){
 if(!secret||!/^([a-f0-9]{64})$/i.test(secret)||!header?.startsWith('Bearer '))return false;
 const supplied=Buffer.from(header.slice(7));const expected=Buffer.from(secret);
 return supplied.length===expected.length&&timingSafeEqual(supplied,expected);
}
function invalid(reply:any){reply.code(400).send({error:'Invalid input'});}
function toSafeUser(user:any):SafeUser{return {id:user.id,username:user.username,role:user.role,disabled:Boolean(user.disabled),banned:Boolean(user.banned),bannedUntil:user.bannedUntil??null,projects:(user.projects??[]).map((p:any)=>({slug:p.slug,runtime:p.runtime,status:p.status}))};}
export function roleChangeAllowed(input:{currentRole:string;nextRole:'admin'|'user';adminCount:number}){
 return !(input.currentRole==='admin'&&input.nextRole==='user'&&input.adminCount<=1);
}

export const botApi:FastifyPluginAsync<BotApiDependencies>=async(app,deps)=>{
 app.addHook('preHandler',async(req,reply)=>{
  if(!deps.secret){reply.code(503).send({error:'Bot API not configured'});return;}
  if(!authorized(req.headers.authorization,deps.secret)){reply.code(401).send({error:'Unauthorized'});return;}
 });
 app.get(`${root}/status`,async()=>{const s=await deps.status();return {users:s.users,projects:s.projects,running:s.running,stopped:s.stopped};});
 app.post(`${root}/users/search`,async(req:any,reply)=>{
  const parsed=z.object({query:z.string().trim().max(64).optional()}).safeParse(req.body??{});if(!parsed.success)return invalid(reply);
  const users=await deps.listUsers(parsed.data.query);return {users:users.map(toSafeUser)};
 });
 app.post(`${root}/users/:id/ban`,async(req:any,reply)=>{
  const id=uuid.safeParse(req.params.id);const body=z.object({until:z.iso.datetime().nullable(),reason:z.string().trim().max(256).optional(),idempotencyKey:uuid}).safeParse(req.body);
  if(!id.success||!body.success)return invalid(reply);
  const until=body.data.until===null?null:new Date(body.data.until);const max=Date.now()+365*24*60*60*1000;
  if(until&&(until.getTime()<=Date.now()||until.getTime()>max))return invalid(reply);
  const result=await deps.banUser(id.data,until,body.data.reason,body.data.idempotencyKey);
  return {ok:result.failures.length===0,stoppedProjects:result.stoppedProjects,stopFailures:result.failures.length};
 });
 app.post(`${root}/users/:id/unban`,async(req:any,reply)=>{
  const id=uuid.safeParse(req.params.id);const body=z.object({idempotencyKey:uuid}).safeParse(req.body);
  if(!id.success||!body.success)return invalid(reply);await deps.unbanUser(id.data,body.data.idempotencyKey);return {ok:true};
 });
 app.post(`${root}/users/:id/role`,async(req:any,reply)=>{
  const id=uuid.safeParse(req.params.id);const body=z.object({role:z.enum(['admin','user']),idempotencyKey:uuid}).safeParse(req.body);
  if(!id.success||!body.success)return invalid(reply);await deps.setRole(id.data,body.data.role,body.data.idempotencyKey);return {ok:true};
 });
 app.get(`${root}/security-events`,async(req:any,reply)=>{
  const parsed=z.coerce.number().int().min(1).max(200).default(50).safeParse(req.query?.limit);if(!parsed.success)return invalid(reply);
  const events=await deps.pendingEvents(parsed.data);return {events:events.map(e=>({source:e.source,windowStart:e.windowStart,attemptCount:e.attemptCount,ids:e.ids}))};
 });
 app.post(`${root}/security-events/ack`,async(req:any,reply)=>{
  const body=z.object({ids:z.array(z.string().min(1).max(80)).min(1).max(200)}).safeParse(req.body);if(!body.success)return invalid(reply);
  return deps.ackEvents(body.data.ids);
 });
 app.get(`${root}/support/pending`,async(req:any,reply)=>{
  const parsed=z.coerce.number().int().min(1).max(100).default(50).safeParse(req.query?.limit);if(!parsed.success)return invalid(reply);
  const messages=await deps.pendingSupport(parsed.data);return {messages:messages.map(m=>({conversationId:m.conversationId,messageId:m.messageId,username:m.username,body:m.body,createdAt:m.createdAt}))};
 });
 app.post(`${root}/support/ack`,async(req:any,reply)=>{
  const body=z.object({ids:z.array(uuid).min(1).max(100)}).safeParse(req.body);if(!body.success)return invalid(reply);
  return deps.ackSupport(body.data.ids);
 });
 app.get(`${root}/support/inbox`,async(req:any,reply)=>{
  const parsed=z.coerce.number().int().min(1).max(100).default(50).safeParse(req.query?.limit);if(!parsed.success)return invalid(reply);
  const threads=await deps.supportInbox(parsed.data);return {threads:threads.map(t=>({conversationId:t.conversationId,username:t.username,status:t.status,updatedAt:t.updatedAt,lastMessage:t.lastMessage}))};
 });
 app.post(`${root}/support/:id/reply`,async(req:any,reply)=>{
  const id=uuid.safeParse(req.params.id),body=z.object({message:z.string().trim().min(1).max(2000)}).safeParse(req.body);
  if(!id.success||!body.success)return invalid(reply);
  return deps.replySupport(id.data,body.data.message);
 });
 app.post(`${root}/support/:id/resolve`,async(req:any,reply)=>{
  const id=uuid.safeParse(req.params.id);if(!id.success)return invalid(reply);
  return deps.resolveSupport(id.data);
 });
};
