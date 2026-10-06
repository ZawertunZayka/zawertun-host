import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {isIP} from 'node:net';

export type MessengerStore={
 searchUsers:(actorId:string,query:string)=>Promise<unknown[]>;
 listConversations:(actorId:string)=>Promise<unknown[]>;
 createDirect:(actorId:string,username:string)=>Promise<unknown>;
 createGroup:(actorId:string,title:string,usernames:string[])=>Promise<unknown>;
 getMessages:(actorId:string,conversationId:string,after?:string)=>Promise<unknown[]>;
 sendMessage:(actorId:string,conversationId:string,body:string,files?:{filename:string;mediaType:string;data:Buffer}[])=>Promise<unknown>;
 downloadAttachment:(actorId:string,attachmentId:string)=>Promise<{filename:string;mediaType:string;data:Buffer;size:number}|null>;
 addParticipant:(actorId:string,conversationId:string,username:string)=>Promise<unknown>;
 deleteGroup:(actorId:string,conversationId:string)=>Promise<void>;
 heartbeat:(actorId:string)=>Promise<void>;
};
const username=z.string().regex(/^[a-zA-Z0-9_]{3,24}$/);
const id=z.uuid();
const userLimit=(max:number,timeWindow:string)=>({max,timeWindow,hook:'preHandler' as const,keyGenerator:(req:any)=>req.user?.id?`user:${req.user.id}`:`ip:${req.ip}`});
const validPushEndpoint=(value:string)=>{try{const url=new URL(value);const host=url.hostname.toLowerCase();return url.protocol==='https:'&&!url.username&&!url.password&&!isIP(host)&&['fcm.googleapis.com','push.services.mozilla.com','push.apple.com','notify.windows.com'].some(root=>host===root||host.endsWith(`.${root}`));}catch{return false;}};
const rasterImageType=(data:Buffer)=>data.length>=12&&data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]) )?'image/png':data.length>=3&&data[0]===255&&data[1]===216&&data[2]===255?'image/jpeg':data.subarray(0,6).toString('ascii').match(/^GIF8[79]a$/)?'image/gif':data.subarray(0,4).toString('ascii')==='RIFF'&&data.subarray(8,12).toString('ascii')==='WEBP'?'image/webp':null;
export function registerMessengerApi(app:FastifyInstance,store:MessengerStore){
 app.get('/api/messenger/push-config',async()=>{const {messengerPush}=await import('./messengerPush.js');return {publicKey:messengerPush.publicKey(),enabled:Boolean(messengerPush.publicKey())};});
 app.post('/api/messenger/push-subscriptions',{config:{rateLimit:userLimit(10,'1 minute')}},async(req:any,reply)=>{
  const {messengerPush}=await import('./messengerPush.js');const schema=z.object({endpoint:z.string().url().max(2048),keys:z.object({p256dh:z.string().min(32).max(256),auth:z.string().min(16).max(128)})});const body=schema.safeParse(req.body);
  if(!body.success||!validPushEndpoint(body.data.endpoint)||!messengerPush.publicKey()){reply.code(400);return {error:'Push is not available'};}
  await messengerPush.subscribe(req.user.id,body.data.endpoint,body.data.keys.p256dh,body.data.keys.auth);return {ok:true};
 });
 app.delete('/api/messenger/push-subscriptions',{config:{rateLimit:userLimit(10,'1 minute')}},async(req:any,reply)=>{
  const endpoint=z.string().url().max(2048).safeParse(req.query?.endpoint);if(!endpoint.success){reply.code(400);return {error:'Invalid input'};}const {messengerPush}=await import('./messengerPush.js');await messengerPush.unsubscribe(req.user.id,endpoint.data);return {ok:true};
 });
 app.post('/api/messenger/heartbeat',{config:{rateLimit:userLimit(6,'1 minute')}},async(req:any)=>{await store.heartbeat(req.user.id);return {ok:true};});
 app.get('/api/messenger/users',{config:{rateLimit:userLimit(30,'1 minute')}},async(req:any,reply)=>{
  const q=z.string().trim().min(2).max(24).safeParse(req.query?.q);if(!q.success){reply.code(400);return {error:'Invalid input'};}
  return {users:await store.searchUsers(req.user.id,q.data)};
 });
 app.get('/api/messenger/conversations',{config:{rateLimit:userLimit(120,'1 minute')}},async(req:any)=>({conversations:await store.listConversations(req.user.id)}));
 app.post('/api/messenger/conversations',{config:{rateLimit:userLimit(12,'1 hour')}},async(req:any,reply)=>{
  const direct=z.object({username}).safeParse(req.body);if(direct.success){reply.code(201);return store.createDirect(req.user.id,direct.data.username);}
  const group=z.object({title:z.string().trim().min(1).max(80),usernames:z.array(username).min(2).max(49)}).safeParse(req.body);
  if(!group.success){reply.code(400);return {error:'Invalid input'};}
  reply.code(201);return store.createGroup(req.user.id,group.data.title,group.data.usernames);
 });
 app.get('/api/messenger/conversations/:id/messages',{config:{rateLimit:userLimit(180,'1 minute')}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id);if(!conversationId.success){reply.code(400);return {error:'Invalid input'};}
  // Query parameters are decoded by Fastify before they reach this handler. Accept
  // only an explicit ISO-8601 timestamp; PostgreSQL's display format (`...+00`)
  // is ambiguous in URLs because `+` can be decoded as a space by intermediaries.
  const rawAfter=req.query?.after;
  const parsedAfter=rawAfter===undefined?undefined:z.string().datetime({offset:true}).safeParse(rawAfter);
  if(parsedAfter!==undefined&&!parsedAfter.success){reply.code(400);return {error:'Invalid input'};}
  const after=parsedAfter?.data;
  return {messages:await store.getMessages(req.user.id,conversationId.data,after)};
 });
 app.post('/api/messenger/conversations/:id/messages',{config:{rateLimit:userLimit(60,'1 minute')}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id);
  const file=z.object({filename:z.string().trim().min(1).max(180),mediaType:z.string().max(100).optional(),data:z.string().regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)});
  const body=z.object({message:z.string().trim().max(4000),files:z.array(file).max(5).optional()}).refine(v=>v.message.length>0||(v.files?.length||0)>0).safeParse(req.body);
  if(!conversationId.success||!body.success){reply.code(400);return {error:'Invalid input'};}
  const files=(body.data.files||[]).map(f=>({filename:f.filename.replace(/[\\/\x00-\x1f\x7f]/g,'_').slice(0,180),mediaType:f.mediaType||'application/octet-stream',data:Buffer.from(f.data,'base64')}));
  if(files.some(f=>f.data.length===0||f.data.length>8*1024*1024)||files.reduce((n,f)=>n+f.data.length,0)>16*1024*1024){reply.code(413);return {error:'Files are too large'};}
  return store.sendMessage(req.user.id,conversationId.data,body.data.message,files);
 });
 app.get('/api/messenger/attachments/:id/preview',{config:{rateLimit:userLimit(90,'1 minute')}},async(req:any,reply)=>{
  const attachmentId=id.safeParse(req.params.id);if(!attachmentId.success){reply.code(400);return {error:'Invalid input'};}
  const file=await store.downloadAttachment(req.user.id,attachmentId.data);if(!file){reply.code(404);return {error:'Not found'};}
  const type=rasterImageType(file.data);if(!type){reply.code(415);return {error:'Preview unavailable'};}
  reply.header('Content-Type',type).header('Content-Disposition','inline').header('Content-Length',String(file.size)).header('X-Content-Type-Options','nosniff').header('Content-Security-Policy',"default-src 'none'; sandbox").header('Cache-Control','private, no-store');return reply.send(file.data);
 });
 app.get('/api/messenger/attachments/:id',{config:{rateLimit:userLimit(90,'1 minute')}},async(req:any,reply)=>{
  const attachmentId=id.safeParse(req.params.id);if(!attachmentId.success){reply.code(400);return {error:'Invalid input'};}
  const file=await store.downloadAttachment(req.user.id,attachmentId.data);if(!file){reply.code(404);return {error:'Not found'};}
  const filename=file.filename.replace(/[\r\n"\\]/g,'_');reply.header('Content-Type','application/octet-stream').header('Content-Disposition',`attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`).header('Content-Length',String(file.size)).header('X-Content-Type-Options','nosniff').header('Cache-Control','private, no-store');return reply.send(file.data);
 });
 app.post('/api/messenger/conversations/:id/participants',{config:{...userLimit(20,'1 hour')}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id),body=z.object({username}).safeParse(req.body);
  if(!conversationId.success||!body.success){reply.code(400);return {error:'Invalid input'};}
  return store.addParticipant(req.user.id,conversationId.data,body.data.username);
 });
 app.delete('/api/messenger/conversations/:id',{config:{...userLimit(10,'1 hour')}},async(req:any,reply)=>{
  const conversationId=id.safeParse(req.params.id);if(!conversationId.success){reply.code(400);return {error:'Invalid input'};}
  await store.deleteGroup(req.user.id,conversationId.data);return {ok:true};
 });
}
