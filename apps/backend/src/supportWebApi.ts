import {randomUUID} from 'node:crypto';
import {and,desc,eq} from 'drizzle-orm';
import type {FastifyInstance} from 'fastify';
import {db,sql} from './db.js';
import {support_conversations,support_messages} from './schema.js';
import {config} from './config.js';
import {z} from 'zod';

export function registerSupportWebApi(app:FastifyInstance){
 app.get('/api/support/messages',async(req:any)=>{
  const [conversation]=await db.select({id:support_conversations.id,status:support_conversations.status}).from(support_conversations).where(eq(support_conversations.user_id,req.user.id)).orderBy(desc(support_conversations.updated_at)).limit(1);
  if(!conversation)return {conversation:null,messages:[]};
  const recent=await db.select({id:support_messages.id,sender:support_messages.sender,body:support_messages.body,created_at:support_messages.created_at}).from(support_messages).where(eq(support_messages.conversation_id,conversation.id)).orderBy(desc(support_messages.created_at)).limit(200);
  return {conversation,messages:recent.reverse()};
 });
 app.post('/api/support/messages',{config:{rateLimit:{max:8,timeWindow:'15 minutes',hook:'preHandler'}}},async(req:any)=>{
  const {message}=z.object({message:z.string().trim().min(1).max(2000)}).parse(req.body);
  const conversationId=await sql.begin(async tx=>{
   await tx`select pg_advisory_xact_lock(hashtextextended(${req.user.id},3))`;
   const [{used,count}]=await tx`select coalesce(sum(octet_length(m.body)),0) as used,count(*)::int as count
    from support_messages m join support_conversations c on c.id=m.conversation_id where c.user_id=${req.user.id}`;
   if(Number(used)+Buffer.byteLength(message)>config.SUPPORT_STORAGE_MB*1024*1024||count>=1000){
    throw Object.assign(new Error('SUPPORT_STORAGE_QUOTA'),{statusCode:409});
   }
   let [conversation]=await tx`select id from support_conversations where user_id=${req.user.id} and status='open' limit 1`;
   if(!conversation){
    [conversation]=await tx`insert into support_conversations(id,user_id) values(${randomUUID()},${req.user.id}) returning id`;
   }
   await tx`update support_conversations set updated_at=now() where id=${conversation.id}`;
   await tx`insert into support_messages(id,conversation_id,sender,body) values(${randomUUID()},${conversation.id},'user',${message})`;
   await tx`insert into audit_logs(id,user_id,action) values(${randomUUID()},${req.user.id},${'support.message:'+conversation.id})`;
   return conversation.id;
  });
  return {ok:true,conversation_id:conversationId};
 });
}
