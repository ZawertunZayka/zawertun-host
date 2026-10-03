import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {botApi,roleChangeAllowed} from '../src/botApi.js';

const secret='a'.repeat(64);
function deps(){return {
 secret,
 listUsers:async()=>[{id:'123e4567-e89b-42d3-a456-426614174000',username:'student',role:'user',disabled:false,banned:false,bannedUntil:null,email:'hidden@example.com',password_hash:'secret',projects:[{slug:'hello',runtime:'php',status:'running'}]}],
 banUser:async(id:string,until:Date|null,reason:string|undefined,key:string)=>({ok:true,id,until,reason,key,stoppedProjects:1,failures:[]}),
 unbanUser:async()=>({ok:true}),setRole:async()=>({ok:true}),status:async()=>({users:2,projects:3,running:2,stopped:1}),
 pendingEvents:async()=>[{source:'host',windowStart:'2026-09-24T12:00:00.000Z',attemptCount:2,ids:['event:opaque']}],ackEvents:async(ids:string[])=>({acknowledged:ids.length}),
 pendingSupport:async()=>[{conversationId:'123e4567-e89b-42d3-a456-426614174000',messageId:'123e4567-e89b-42d3-a456-426614174001',username:'student',body:'Help',createdAt:new Date('2026-09-24T12:00:00Z')}],ackSupport:async(ids:string[])=>({acknowledged:ids.length}),
 supportInbox:async()=>[{conversationId:'123e4567-e89b-42d3-a456-426614174000',username:'student',status:'open' as const,updatedAt:new Date(),lastMessage:'Help'}],replySupport:async()=>({ok:true,username:'student'}),resolveSupport:async()=>({ok:true,username:'student'})
};}
async function appFor(overrides:Partial<ReturnType<typeof deps>>={}){const app=Fastify({logger:false});await app.register(botApi,{...deps(),...overrides});return app;}

test('internal API rejects missing and invalid bearer credentials',async()=>{
 const app=await appFor();
 for(const authorization of [undefined,'Bearer wrong']){
  const response=await app.inject({method:'GET',url:'/internal/bot/v1/status',headers:authorization?{authorization}:{}});
  assert.equal(response.statusCode,401);
 }
 await app.close();
});

test('user search exposes only the documented safe fields',async()=>{
 const app=await appFor();const response=await app.inject({method:'POST',url:'/internal/bot/v1/users/search',headers:{authorization:`Bearer ${secret}`},payload:{query:'student'}});
 assert.equal(response.statusCode,200);const user=response.json().users[0];
 assert.deepEqual(Object.keys(user).sort(),['banned','bannedUntil','disabled','id','projects','role','username'].sort());
 assert.equal(JSON.stringify(user).includes('secret'),false);assert.equal(JSON.stringify(user).includes('@'),false);
 await app.close();
});

test('ban endpoint validates inputs and forwards idempotency key',async()=>{
 let call:any;const app=await appFor({banUser:async(...args:any[])=>{call=args;return {ok:true,stoppedProjects:1,failures:[]};}});
 const response=await app.inject({method:'POST',url:'/internal/bot/v1/users/not-a-uuid/ban',headers:{authorization:`Bearer ${secret}`},payload:{until:null,idempotencyKey:'bad'}});
 assert.equal(response.statusCode,400);
 const id='123e4567-e89b-42d3-a456-426614174000';const key='123e4567-e89b-42d3-a456-426614174001';
 const valid=await app.inject({method:'POST',url:`/internal/bot/v1/users/${id}/ban`,headers:{authorization:`Bearer ${secret}`},payload:{until:null,idempotencyKey:key}});
 assert.equal(valid.statusCode,200);assert.equal(call[0],id);assert.equal(call[3],key);
 await app.close();
});

test('role changes cannot demote the final admin or mutate an unchanged role',()=>{
 assert.equal(roleChangeAllowed({currentRole:'admin',nextRole:'user',adminCount:1}),false);
 assert.equal(roleChangeAllowed({currentRole:'admin',nextRole:'user',adminCount:2}),true);
 assert.equal(roleChangeAllowed({currentRole:'user',nextRole:'user',adminCount:1}),true);
});

test('support endpoints require the internal bearer secret and expose only support fields',async()=>{
 const app=await appFor();
 const denied=await app.inject({method:'GET',url:'/internal/bot/v1/support/inbox'});assert.equal(denied.statusCode,401);
 const headers={authorization:`Bearer ${secret}`};
 const pending=await app.inject({method:'GET',url:'/internal/bot/v1/support/pending',headers});assert.equal(pending.statusCode,200);assert.deepEqual(Object.keys(pending.json().messages[0]).sort(),['body','conversationId','createdAt','messageId','username'].sort());
 const invalid=await app.inject({method:'POST',url:'/internal/bot/v1/support/not-a-uuid/reply',headers,payload:{message:'Hi'}});assert.equal(invalid.statusCode,400);
 let reply:any;const app2=await appFor({replySupport:async(id,body)=>{reply={id,body};return {ok:true,username:'student'}}});
 const valid=await app2.inject({method:'POST',url:'/internal/bot/v1/support/123e4567-e89b-42d3-a456-426614174000/reply',headers,payload:{message:' Dziękuję '}});assert.equal(valid.statusCode,200);assert.equal(reply.body,'Dziękuję');
 await app.close();await app2.close();
});
