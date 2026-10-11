import {randomUUID} from 'node:crypto';
import {sql} from './db.js';
import {messengerPush} from './messengerPush.js';

const missing=()=>Object.assign(new Error('Conversation not found'),{statusCode:404});
const conflict=()=>Object.assign(new Error('User is already in this group'),{statusCode:409});
const normalize=(s:string)=>s.trim().toLowerCase();
const activeUserSql=(id:string)=>sql`select id,username,avatar_data from users where id=${id} and disabled=false and (banned=false or (banned_until is not null and banned_until<=now())) limit 1`;

export const messengerStore={
 async heartbeat(actorId:string){await sql`update users set messenger_last_seen_at=now() where id=${actorId} and disabled=false and (banned=false or (banned_until is not null and banned_until<=now()))`;},
 async searchUsers(actorId:string,query:string){
  const needle=`%${query.replace(/[\\%_]/g,'\\$&')}%`;
  return sql`select id,username,avatar_data,supporter from users where id<>${actorId} and disabled=false and (banned=false or (banned_until is not null and banned_until<=now())) and username ilike ${needle} escape '\\' order by username limit 20`;
 },
 async listConversations(actorId:string){
  return sql`select c.id,c.kind,c.title,mine.role as my_role,
    (select coalesce(json_agg(json_build_object('id',u.id,'username',u.username,'avatar_data',u.avatar_data,'supporter',u.supporter,'online',u.messenger_last_seen_at>now()-interval '75 seconds') order by u.username),'[]'::json) from messenger_participants p join users u on u.id=p.user_id where p.conversation_id=c.id and p.user_id<>${actorId}) as participants,
    (select body from messenger_messages m where m.conversation_id=c.id order by m.created_at desc limit 1) as last_message,
    (select u.username from messenger_messages m join users u on u.id=m.sender_id where m.conversation_id=c.id order by m.created_at desc limit 1) as last_sender,
    (select created_at from messenger_messages m where m.conversation_id=c.id order by m.created_at desc limit 1) as message_at,
    (select count(*)::int from messenger_messages m where m.conversation_id=c.id and m.sender_id<>${actorId} and (mine.last_read_at is null or m.created_at>mine.last_read_at)) as unread_count
   from messenger_conversations c join messenger_participants mine on mine.conversation_id=c.id where mine.user_id=${actorId} and exists(select 1 from users a where a.id=${actorId} and a.disabled=false and (a.banned=false or (a.banned_until is not null and a.banned_until<=now())))
   order by coalesce(c.last_message_at,c.created_at) desc limit 100`;
 },
 async createDirect(actorId:string,username:string){
  if(!await activeUserSql(actorId).then(x=>x[0]))throw missing();
  const [target]=await sql`select id,username from users where lower(username)=${normalize(username)} and disabled=false and (banned=false or (banned_until is not null and banned_until<=now())) limit 1`;
  if(!target||target.id===actorId)throw missing();
  const [a,b]=[String(actorId),String(target.id)].sort(),directKey=`${a}:${b}`,id=randomUUID();
  const conversation=await sql.begin(async tx=>{
   await tx`insert into messenger_conversations(id,kind,created_by,direct_key) values(${id},'direct',${actorId},${directKey}) on conflict(direct_key) do nothing`;
   const [existing]=await tx`select id from messenger_conversations where direct_key=${directKey}`;
   await tx`insert into messenger_participants(conversation_id,user_id,role) values(${existing.id},${a},'member'),(${existing.id},${b},'member') on conflict do nothing`;
   return existing;
  });
  return {id:conversation.id,kind:'direct',title:null,username:target.username};
 },
 async createGroup(actorId:string,title:string,usernames:string[]){
  const normalized=usernames.map(normalize);
  if(new Set(normalized).size!==normalized.length)throw Object.assign(new Error('Duplicate group member'),{statusCode:400});
  const participants:any[]=[];
  for(const name of normalized){const [user]=await sql`select id,username from users where lower(username)=${name} and disabled=false and (banned=false or (banned_until is not null and banned_until<=now())) limit 1`;if(!user||user.id===actorId)throw missing();participants.push(user);}
  const id=randomUUID();
  await sql.begin(async tx=>{
   await tx`insert into messenger_conversations(id,kind,title,created_by) values(${id},'group',${title},${actorId})`;
   await tx`insert into messenger_participants(conversation_id,user_id,role) values(${id},${actorId},'owner')`;
   for(const user of participants)await tx`insert into messenger_participants(conversation_id,user_id,role) values(${id},${user.id},'member')`;
   await tx`insert into audit_logs(id,user_id,action) values(${randomUUID()},${actorId},${'messenger.group.create:'+id})`;
  });
  return {id,kind:'group',title,participants:participants.map(p=>({id:p.id,username:p.username}))};
 },
 async getMessages(actorId:string,conversationId:string,after?:string){
  const [membership]=await sql`select 1 from messenger_participants p join users u on u.id=p.user_id where p.conversation_id=${conversationId} and p.user_id=${actorId} and u.disabled=false and (u.banned=false or (u.banned_until is not null and u.banned_until<=now()))`;
  if(!membership)throw missing();
  await sql`update messenger_participants set last_read_at=now() where conversation_id=${conversationId} and user_id=${actorId}`;
  if(after)return sql`select m.id,m.sender_id,u.username as sender_name,u.supporter as sender_supporter,m.body,m.created_at,(select coalesce(json_agg(json_build_object('id',a.id,'filename',a.filename,'size_bytes',a.size_bytes,'media_type',a.media_type)),'[]'::json) from messenger_attachments a where a.message_id=m.id) as attachments from messenger_messages m join users u on u.id=m.sender_id where m.conversation_id=${conversationId} and m.created_at>=${sql.typed(after,1184)} order by m.created_at limit 150`;
  return sql`select * from (select m.id,m.sender_id,u.username as sender_name,u.supporter as sender_supporter,m.body,m.created_at,(select coalesce(json_agg(json_build_object('id',a.id,'filename',a.filename,'size_bytes',a.size_bytes,'media_type',a.media_type)),'[]'::json) from messenger_attachments a where a.message_id=m.id) as attachments from messenger_messages m join users u on u.id=m.sender_id where m.conversation_id=${conversationId} order by m.created_at desc limit 100) recent order by created_at`;
 },
 async sendMessage(actorId:string,conversationId:string,body:string,files:{filename:string;mediaType:string;data:Buffer}[]=[]){
  const [result]=await sql.begin(async tx=>{
   const [member]=await tx`select 1 from messenger_participants p join users u on u.id=p.user_id where p.conversation_id=${conversationId} and p.user_id=${actorId} and u.disabled=false and (u.banned=false or (u.banned_until is not null and u.banned_until<=now()))`;
   if(!member)throw missing();
   const [message]=await tx`insert into messenger_messages(id,conversation_id,sender_id,body) values(${randomUUID()},${conversationId},${actorId},${body}) returning id,sender_id,body,created_at`;
   for(const file of files)await tx`insert into messenger_attachments(id,message_id,filename,media_type,size_bytes,data) values(${randomUUID()},${message.id},${file.filename},${file.mediaType.slice(0,100)},${file.data.length},${file.data})`;
   await tx`update messenger_conversations set last_message_at=${message.created_at} where id=${conversationId}`;
   await tx`insert into audit_logs(id,user_id,action) values(${randomUUID()},${actorId},${'messenger.message:'+conversationId})`;
   const attachments=files.map((f)=>({filename:f.filename,size_bytes:f.data.length}));return [{...message,attachments}];
  });
  void messengerPush.notifyConversation(conversationId,actorId).catch(()=>console.warn('Messenger push delivery failed'));
  return result;
 },
 async downloadAttachment(actorId:string,attachmentId:string){
  const [file]=await sql`select a.filename,a.media_type,a.size_bytes,a.data from messenger_attachments a join messenger_messages m on m.id=a.message_id join messenger_participants p on p.conversation_id=m.conversation_id join users u on u.id=p.user_id where a.id=${attachmentId} and p.user_id=${actorId} and u.disabled=false and (u.banned=false or (u.banned_until is not null and u.banned_until<=now())) limit 1`;
  return file?{filename:file.filename,mediaType:file.media_type,data:file.data,size:file.size_bytes}:null;
 },
 async addParticipant(actorId:string,conversationId:string,username:string){
  const [group]=await sql`select c.kind,p.role from messenger_conversations c join messenger_participants p on p.conversation_id=c.id where c.id=${conversationId} and p.user_id=${actorId}`;
  if(!group||group.kind!=='group'||group.role!=='owner')throw missing();
  const [target]=await sql`select id,username,avatar_data from users where lower(username)=${normalize(username)} and disabled=false and (banned=false or (banned_until is not null and banned_until<=now())) limit 1`;
  if(!target||target.id===actorId)throw missing();
  const inserted=await sql`insert into messenger_participants(conversation_id,user_id,role) values(${conversationId},${target.id},'member') on conflict do nothing returning user_id`;
  if(!inserted.length)throw conflict();
  await sql`insert into audit_logs(id,user_id,action) values(${randomUUID()},${actorId},${'messenger.group.add:'+conversationId})`;
  return {user:target};
 },
 async deleteGroup(actorId:string,conversationId:string){
  const deleted=await sql`delete from messenger_conversations c using messenger_participants p where c.id=${conversationId} and c.kind='group' and p.conversation_id=c.id and p.user_id=${actorId} and p.role='owner' returning c.id`;
  if(!deleted.length)throw missing();
  await sql`insert into audit_logs(id,user_id,action) values(${randomUUID()},${actorId},${'messenger.group.delete:'+conversationId})`;
 }
};
