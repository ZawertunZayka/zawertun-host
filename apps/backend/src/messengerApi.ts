import type {FastifyInstance} from 'fastify';
import {z} from 'zod';

export type MessengerStore={
 searchUsers:(actorId:string,query:string)=>Promise<unknown[]>;
 listConversations:(actorId:string)=>Promise<unknown[]>;
 createDirect:(actorId:string,username:string)=>Promise<unknown>;
 createGroup:(actorId:string,title:string,usernames:string[])=>Promise<unknown>;
 getMessages:(actorId:string,conversationId:string,after?:Date)=>Promise<unknown[]>;
 sendMessage:(actorId:string,conversationId:string,body:string)=>Promise<unknown>;
 addParticipant:(actorId:string,conversationId:string,username:string)=>Promise<unknown>;
 deleteGroup:(actorId:string,conversationId:string)=>Promise<void>;
};
const username=z.string().regex(/^[a-zA-Z0-9_]{3,24}$/);
const id=z.uuid();
export function registerMessengerApi(app:FastifyInstance,store:MessengerStore){
 app.get('/api/messenger/users',{config:{rateLimit:{max:30,timeWindow:'1 minute',hook:'preHandler'}}},async(req:any,reply)=>{
  const q=z.string().trim().min(2).max(24).safeParse(req.query?.q);if(!q.success){reply.code(400);return {error:'Invalid input'};}
  return {users:await store.searchUsers(req.user.id,q.data)};
 });
 app.get('/api/messenger/conversations',{config:{rateLimit:{max:60,timeWindow:'1 minute',hook:'preHandler'}}},async(req:any)=>({conversations:await store.listConversations(req.user.id)}));
 app.post('/api/messenger/conversations',{config:{rateLimit:{max:12,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any,reply)=>{
  const direct=z.object({username}).safeParse(req.body);if(direct.success){reply.code(201);return store.createDirect(req.user.id,direct.data.username);}
  const group=z.object({title:z.string().trim().min(1).max(80),usernames:z.array(username).min(2).max(49)}).safeParse(req.body);
  if(!group.success){reply.code(400);return {error:'Invalid input'};}
  reply.code(201);return store.createGroup(req.user.id,group.data.title,group.data.usernames);
 });
 app.get('/api/messenger/conversations/:id/messages',{config:{rateLimit:{max:120,timeWindow:'1 minute',hook:'preHandler'}}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id);if(!conversationId.success){reply.code(400);return {error:'Invalid input'};}
  const after=req.query?.after===undefined?undefined:new Date(String(req.query.after));
  if(after&&!Number.isFinite(after.getTime())){reply.code(400);return {error:'Invalid input'};}
  return {messages:await store.getMessages(req.user.id,conversationId.data,after)};
 });
 app.post('/api/messenger/conversations/:id/messages',{config:{rateLimit:{max:40,timeWindow:'1 minute',hook:'preHandler'}}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id),body=z.object({message:z.string().trim().min(1).max(4000)}).safeParse(req.body);
  if(!conversationId.success||!body.success){reply.code(400);return {error:'Invalid input'};}
  return store.sendMessage(req.user.id,conversationId.data,body.data.message);
 });
 app.post('/api/messenger/conversations/:id/participants',{config:{rateLimit:{max:20,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id),body=z.object({username}).safeParse(req.body);
  if(!conversationId.success||!body.success){reply.code(400);return {error:'Invalid input'};}
  return store.addParticipant(req.user.id,conversationId.data,body.data.username);
 });
 app.delete('/api/messenger/conversations/:id',{config:{rateLimit:{max:10,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id);if(!conversationId.success){reply.code(400);return {error:'Invalid input'};}
  await store.deleteGroup(req.user.id,conversationId.data);return {ok:true};
 });
}
