import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerMessengerApi,type MessengerStore} from '../src/messengerApi.js';

const owner='123e4567-e89b-42d3-a456-426614174000';
const conversation='123e4567-e89b-42d3-a456-426614174001';
function store(overrides:Partial<MessengerStore>={}):MessengerStore{return {
 searchUsers:async()=>[{id:'user-2',username:'learner',avatar_data:null}],listConversations:async()=>[{id:conversation,kind:'direct',participants:[]}],
 heartbeat:async()=>{},downloadAttachment:async()=>null,
 createDirect:async()=>({id:conversation,kind:'direct'}),createGroup:async(actorId,title,usernames)=>({id:conversation,kind:'group',title,usernames}),
 getMessages:async()=>[{id:'m1',sender_id:owner,body:'Hi'}],sendMessage:async(actorId,id,body)=>({sender_id:actorId,body}),
 addParticipant:async(actorId,id,username)=>({user:{username}}),deleteGroup:async()=>{},...overrides
};}
async function createApp(data:MessengerStore=store()){
 const app=Fastify({logger:false});app.addHook('onRequest',async(req:any)=>{req.user={id:owner};});registerMessengerApi(app,data);return app;
}

test('messenger lists and retrieves only the authenticated account context',async()=>{
 let actor='';const app=await createApp(store({listConversations:async(id)=>{actor=id;return [{id:conversation}]},getMessages:async(id,cid)=>{actor=id;assert.equal(cid,conversation);return [{id:'m1'}]}}));
 const list=await app.inject({method:'GET',url:'/api/messenger/conversations'});assert.equal(list.statusCode,200);assert.equal(actor,owner);
 const messages=await app.inject({method:'GET',url:`/api/messenger/conversations/${conversation}/messages`});assert.equal(messages.statusCode,200);assert.equal(actor,owner);
 const invalid=await app.inject({method:'GET',url:'/api/messenger/conversations/not-a-uuid/messages'});assert.equal(invalid.statusCode,400);await app.close();
});

test('message cursor accepts ISO-8601 and rejects PostgreSQL display timestamps',async()=>{
 let cursor='';const app=await createApp(store({getMessages:async(_id,_conversation,after)=>{cursor=after||'';return [];}}));
 const valid=await app.inject({method:'GET',url:`/api/messenger/conversations/${conversation}/messages?after=2026-10-03T14%3A10%3A38.380Z`});
 assert.equal(valid.statusCode,200);assert.equal(cursor,'2026-10-03T14:10:38.380Z');
 const ambiguous=await app.inject({method:'GET',url:`/api/messenger/conversations/${conversation}/messages?after=2026-10-03%2014%3A10%3A38.380691%2B00`});
 assert.equal(ambiguous.statusCode,400);await app.close();
});

test('messenger sends bounded attachments and returns them only through the participant-scoped download route',async()=>{
 let received:any;const app=await createApp(store({sendMessage:async(_actor,_conversation,body,files)=>{received={body,files};return {id:'message-1',body,attachments:files?.map(f=>({filename:f.filename,size_bytes:f.data.length}))}},downloadAttachment:async()=>({filename:'notes.txt',mediaType:'text/plain',data:Buffer.from('safe'),size:4})}));
 const sent=await app.inject({method:'POST',url:`/api/messenger/conversations/${conversation}/messages`,payload:{message:'',files:[{filename:'../notes.txt',mediaType:'text/plain',data:Buffer.from('safe').toString('base64')}]}});
 assert.equal(sent.statusCode,200);assert.equal(received.files[0].filename,'.._notes.txt');assert.equal(received.files[0].data.toString(),'safe');
 const download=await app.inject({method:'GET',url:'/api/messenger/attachments/123e4567-e89b-42d3-a456-426614174002'});assert.equal(download.statusCode,200);assert.equal(download.headers['content-type'],'application/octet-stream');assert.match(download.headers['content-disposition'],/attachment/);assert.equal(download.body,'safe');
 await app.close();
});

test('raster photo previews are served inline only for the authenticated conversation participant',async()=>{
 const png=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);const app=await createApp(store({downloadAttachment:async()=>({filename:'photo.png',mediaType:'image/png',data:png,size:png.length})}));
 const preview=await app.inject({method:'GET',url:'/api/messenger/attachments/123e4567-e89b-42d3-a456-426614174002/preview'});assert.equal(preview.statusCode,200);assert.equal(preview.headers['content-type'],'image/png');assert.equal(preview.headers['content-disposition'],'inline');assert.equal(preview.headers['x-content-type-options'],'nosniff');await app.close();
});

test('messenger creates direct and group chats with validated members',async()=>{
 let direct='',group:any;const app=await createApp(store({createDirect:async(actor,username)=>{direct=username;return {kind:'direct'}},createGroup:async(actor,title,usernames)=>{group={title,usernames};return {kind:'group'};}}));
 const dm=await app.inject({method:'POST',url:'/api/messenger/conversations',payload:{username:'learner'}});assert.equal(dm.statusCode,201);assert.equal(direct,'learner');
 const invalid=await app.inject({method:'POST',url:'/api/messenger/conversations',payload:{title:'Class',usernames:['one']}});assert.equal(invalid.statusCode,400);
 const created=await app.inject({method:'POST',url:'/api/messenger/conversations',payload:{title:'Class chat',usernames:['student_1','student_2']}});assert.equal(created.statusCode,201);assert.deepEqual(group,{title:'Class chat',usernames:['student_1','student_2']});
 await app.close();
});

test('messages validate length, use conversation membership checks and scope group actions',async()=>{
 let sent='',added='',deleted='';const app=await createApp(store({sendMessage:async(actor,cid,body)=>{assert.equal(cid,conversation);sent=body;return {body}},addParticipant:async(actor,cid,username)=>{added=username;return {ok:true}},deleteGroup:async(actor,cid)=>{deleted=cid;}}));
 const message=await app.inject({method:'POST',url:`/api/messenger/conversations/${conversation}/messages`,payload:{message:' Hello there '}});assert.equal(message.statusCode,200);assert.equal(sent,'Hello there');
 const tooLong=await app.inject({method:'POST',url:`/api/messenger/conversations/${conversation}/messages`,payload:{message:'x'.repeat(4001)}});assert.equal(tooLong.statusCode,400);
 const member=await app.inject({method:'POST',url:`/api/messenger/conversations/${conversation}/participants`,payload:{username:'friend'}});assert.equal(member.statusCode,200);assert.equal(added,'friend');
 const remove=await app.inject({method:'DELETE',url:`/api/messenger/conversations/${conversation}`});assert.equal(remove.statusCode,200);assert.equal(deleted,conversation);await app.close();
});

test('messenger failures can hide unauthorized conversations as not found',async()=>{
 const app=await createApp(store({getMessages:async()=>{throw Object.assign(new Error('Conversation not found'),{statusCode:404});}}));
 const response=await app.inject({method:'GET',url:`/api/messenger/conversations/${conversation}/messages`});assert.equal(response.statusCode,404);await app.close();
});
