import webPush from 'web-push';
import {randomUUID} from 'node:crypto';
import {sql} from './db.js';
import {webPushConfig} from './config.js';

const enabled=Boolean(webPushConfig.publicKey&&webPushConfig.privateKey);
if(enabled)webPush.setVapidDetails('mailto:lekse2122@gmail.com',webPushConfig.publicKey,webPushConfig.privateKey);

export const messengerPush={
 publicKey:()=>enabled?webPushConfig.publicKey:'',
 async subscribe(userId:string,endpoint:string,p256dh:string,auth:string){
  await sql`insert into messenger_push_subscriptions(id,user_id,endpoint,p256dh,auth_key) values(${randomUUID()},${userId},${endpoint},${p256dh},${auth}) on conflict(endpoint) do update set user_id=excluded.user_id,p256dh=excluded.p256dh,auth_key=excluded.auth_key,updated_at=now()`;
 },
 async unsubscribe(userId:string,endpoint:string){await sql`delete from messenger_push_subscriptions where user_id=${userId} and endpoint=${endpoint}`;},
 async notifyUser(userId:string,body:string){
  if(!enabled)return;
  const targets=await sql`select id,endpoint,p256dh,auth_key from messenger_push_subscriptions where user_id=${userId}`;
  const payload=JSON.stringify({title:'Zawertun Host',body,url:'/messages'});
  await Promise.all(targets.map(async target=>{try{await webPush.sendNotification({endpoint:target.endpoint,keys:{p256dh:target.p256dh,auth:target.auth_key}},payload,{TTL:60});}catch(error:any){const status=Number(error?.statusCode);if(status===404||status===410)await sql`delete from messenger_push_subscriptions where id=${target.id}`;else console.warn('Messenger push delivery failed');}}));
 },
 async notifyConversation(conversationId:string,senderId:string){
  if(!enabled)return;
  const targets=await sql`select s.id,s.endpoint,s.p256dh,s.auth_key from messenger_push_subscriptions s join messenger_participants p on p.user_id=s.user_id where p.conversation_id=${conversationId} and s.user_id<>${senderId}`;
  const payload=JSON.stringify({title:'Nowa wiadomość · Zawertun Host',body:'Otrzymano nową wiadomość.',url:'/messages'});
  await Promise.all(targets.map(async target=>{try{await webPush.sendNotification({endpoint:target.endpoint,keys:{p256dh:target.p256dh,auth:target.auth_key}},payload,{TTL:60});}catch(error:any){const status=Number(error?.statusCode);if(status===404||status===410)await sql`delete from messenger_push_subscriptions where id=${target.id}`;else console.warn('Messenger push delivery failed');}}));
 }
};
