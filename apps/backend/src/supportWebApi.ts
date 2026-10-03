import {randomUUID} from 'node:crypto';
import {and,desc,eq} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {db,audit} from './db.js';
import {support_conversations,support_messages} from './schema.js';
import {exclusive} from './runtime.js';
import {z} from 'zod';

export function registerSupportWebApi(app:FastifyInstance){
 app.get('/api/support/messages',async(req:any)=>{
  const [conversation]=await db.select({id:support_conversations.id,status:support_conversations.status}).from(support_conversations).where(eq(support_conversations.user_id,req.user.id)).orderBy(desc(support_conversations.updated_at)).limit(1);
  if(!conversation)return {conversation:null,messages:[]};
  const recent=await db.select({id:support_messages.id,sender:support_messages.sender,body:support_messages.body,created_at:support_messages.created_at}).from(support_messages).where(eq(support_messages.conversation_id,conversation.id)).orderBy(desc(support_messages.created_at)).limit(200);
  return {conversation,messages:recent.reverse()};
 });
 app.post('/api/support/messages',{config:{rateLimit:{max:8,timeWindow:'15 minutes',hook:'preHandler'}}},async(req:any)=>exclusive(async()=>{
  const {message}=z.object({message:z.string().trim().min(1).max(2000)}).parse(req.body);
  let [conversation]=await db.select({id:support_conversations.id}).from(support_conversations).where(and(eq(support_conversations.user_id,req.user.id),eq(support_conversations.status,'open'))).orderBy(desc(support_conversations.updated_at)).limit(1);
  if(!conversation){
   conversation={id:randomUUID()};
   await db.insert(support_conversations).values({id:conversation.id,user_id:req.user.id});
  }
  const now=new Date();
  await db.update(support_conversations).set({updated_at:now}).where(eq(support_conversations.id,conversation.id));
  await db.insert(support_messages).values({id:randomUUID(),conversation_id:conversation.id,sender:'user',body:message});
  await audit(req.user.id,'support.message:'+conversation.id);
  return {ok:true,conversation_id:conversation.id};
 }));
}
