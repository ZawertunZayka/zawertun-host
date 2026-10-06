import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {sql} from './db.js';
import {messengerPush} from './messengerPush.js';
const uuid=z.uuid();
const userLimit=(max:number)=>({max,timeWindow:'1 minute',hook:'preHandler' as const,keyGenerator:(req:any)=>req.user?.id?`user:${req.user.id}`:`ip:${req.ip}`});
export function registerMessengerCalls(app:FastifyInstance){
 app.post('/api/messenger/calls',{config:{rateLimit:userLimit(8)}},async(req:any,reply)=>{
  const input=z.object({conversationId:uuid}).safeParse(req.body);if(!input.success){reply.code(400);return {error:'Invalid input'};}
  const [target]=await sql`select c.id,p.user_id as callee_id from messenger_conversations c join messenger_participants mine on mine.conversation_id=c.id join messenger_participants p on p.conversation_id=c.id and p.user_id<>mine.user_id join users u on u.id=p.user_id where c.id=${input.data.conversationId} and c.kind='direct' and mine.user_id=${req.user.id} and u.disabled=false and (u.banned=false or (u.banned_until is not null and u.banned_until<=now())) limit 1`;
  if(!target){reply.code(404);return {error:'Conversation not found'};}
  const [busy]=await sql`select id from messenger_calls where status in ('ringing','active') and (caller_id=${req.user.id} or callee_id=${req.user.id} or caller_id=${target.callee_id} or callee_id=${target.callee_id}) limit 1`;if(busy){reply.code(409);return {error:'User is already on a call'};}
  const callId=randomUUID();await sql`insert into messenger_calls(id,conversation_id,caller_id,callee_id,status) values(${callId},${target.id},${req.user.id},${target.callee_id},'ringing')`;void messengerPush.notifyUser(target.callee_id,'Połączenie audio przychodzące.').catch(()=>console.warn('Messenger push delivery failed'));return {id:callId,status:'ringing'};
 });
 app.get('/api/messenger/calls',{config:{rateLimit:userLimit(90)}},async(req:any)=>({calls:await sql`select c.id,c.conversation_id,c.caller_id,c.callee_id,c.status,c.created_at,caller.username as caller_name,callee.username as callee_name from messenger_calls c join users caller on caller.id=c.caller_id join users callee on callee.id=c.callee_id where c.status in ('ringing','active') and (c.caller_id=${req.user.id} or c.callee_id=${req.user.id}) order by c.created_at desc limit 10`}));
 app.get('/api/messenger/calls/:id/events',{config:{rateLimit:userLimit(150)}},async(req:any,reply)=>{
  const callId=uuid.safeParse(req.params.id),after=z.coerce.number().int().nonnegative().default(0).safeParse(req.query?.after??0);if(!callId.success||!after.success){reply.code(400);return {error:'Invalid input'};}
  const [member]=await sql`select status from messenger_calls where id=${callId.data} and (caller_id=${req.user.id} or callee_id=${req.user.id})`;if(!member){reply.code(404);return {error:'Call not found'};}
  return {status:member.status,events:await sql`select id,event_type,sender_id,payload,created_at from messenger_call_events where call_id=${callId.data} and sender_id<>${req.user.id} and id>${after.data} order by id limit 100`};
 });
 app.post('/api/messenger/calls/:id/events',{config:{rateLimit:userLimit(180)}},async(req:any,reply)=>{
  const callId=uuid.safeParse(req.params.id),input=z.object({type:z.enum(['offer','answer','ice','accept','reject','end']),payload:z.unknown().optional()}).safeParse(req.body);if(!callId.success||!input.success){reply.code(400);return {error:'Invalid input'};}
  const payload=input.data.payload??null;if(JSON.stringify(payload).length>20000){reply.code(413);return {error:'Signal too large'};}
  const [call]=await sql`select id,status from messenger_calls where id=${callId.data} and (caller_id=${req.user.id} or callee_id=${req.user.id})`;if(!call){reply.code(404);return {error:'Call not found'};}
  if(['offer','answer','ice','accept'].includes(input.data.type)&&['ended','rejected'].includes(call.status)){reply.code(409);return {error:'Call has ended'};}
  if(input.data.type==='accept')await sql`update messenger_calls set status='active' where id=${callId.data} and status='ringing'`;
  if(input.data.type==='reject')await sql`update messenger_calls set status='rejected',ended_at=now() where id=${callId.data} and status='ringing'`;
  if(input.data.type==='end')await sql`update messenger_calls set status='ended',ended_at=now() where id=${callId.data} and status in ('ringing','active')`;
  await sql`insert into messenger_call_events(call_id,sender_id,event_type,payload) values(${callId.data},${req.user.id},${input.data.type},${sql.typed(JSON.stringify(payload),3802)})`;
  return {ok:true};
 });
}
