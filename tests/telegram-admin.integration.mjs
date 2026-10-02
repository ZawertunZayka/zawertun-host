import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from '../apps/backend/node_modules/fastify/fastify.js';
import {botApi} from '../apps/backend/src/botApi.js';
import {isUserBlocked} from '../apps/backend/src/accountAccess.js';
import {createBotHandler} from '../apps/telegram-bot/src/commands.mjs';

test('owner-only Telegram ban stops only the target account and unban never restarts it',async()=>{
 const secret='c'.repeat(64);const ownerId='123456789';const users=[
  {id:'123e4567-e89b-42d3-a456-426614174000',username:'alice',role:'user',disabled:false,banned:false,bannedUntil:null,projects:[{id:'a1',slug:'alice-site',runtime:'php',status:'running'},{id:'a2',slug:'alice-static',runtime:'static',status:'running'}]},
  {id:'123e4567-e89b-42d3-a456-426614174001',username:'bob',role:'user',disabled:false,banned:false,bannedUntil:null,projects:[{id:'b1',slug:'bob-site',runtime:'static',status:'running'}]}
 ];
 const containers=new Map([['a1',{project:true,sftp:true}],['a2',{project:true,sftp:true}],['b1',{project:true,sftp:true}]]);const sessions=new Set(users.map(u=>u.id));
 const app=Fastify({logger:false});await app.register(botApi,{
  secret,listUsers:async query=>users.filter(u=>!query||u.username.includes(query)),
  banUser:async(id,until)=>{const user=users.find(u=>u.id===id);user.banned=true;user.bannedUntil=until;user.projects.forEach(p=>{const c=containers.get(p.id);c.project=false;c.sftp=false;p.status='exited';});sessions.delete(id);return {stoppedProjects:user.projects.length,failures:[]};},
  unbanUser:async id=>{const user=users.find(u=>u.id===id);user.banned=false;user.bannedUntil=null;return {ok:true};},setRole:async()=>({ok:true}),status:async()=>({users:2,projects:3,running:1,stopped:2}),pendingEvents:async()=>[],ackEvents:async()=>({acknowledged:0})
 });
 const requests=[],apiErrors=[];const api={request:async(method,path,body)=>{requests.push(path);const response=await app.inject({method,url:`/internal/bot/v1${path}`,headers:{authorization:`Bearer ${secret}`},...(body===undefined?{}:{payload:body})});if(response.statusCode>=400){apiErrors.push(`${response.statusCode} ${response.body}`);throw new Error(response.body);}return response.json();}};
 const messages=[];const handler=createBotHandler({ownerId,api,now:()=>new Date(),telegram:{sendMessage:async(chatId,text,options)=>messages.push({chatId,text,options}),answerCallbackQuery:async()=>{}}});
 await handler({update_id:1,message:{from:{id:99},chat:{id:99,type:'private'},text:'/status'}});assert.deepEqual(requests,[]);
 await handler({update_id:2,message:{from:{id:123456789},chat:{id:123456789,type:'private'},text:'/ban alice 1h security'}});
 const data=messages[0].options.reply_markup.inline_keyboard[0][0].callback_data;
 await handler({update_id:3,callback_query:{id:'confirm-1',from:{id:123456789},message:{chat:{id:123456789,type:'private'}},data}});
 const alice=users[0],bob=users[1];assert.equal(isUserBlocked(alice),true,`${messages.map(m=>m.text).join(' | ')} API ${apiErrors.join(' | ')}`);assert.equal(sessions.has(alice.id),false);assert.equal(containers.get('a1').project,false);assert.equal(containers.get('a1').sftp,false);assert.equal(containers.get('a2').project,false);assert.equal(containers.get('b1').project,true);assert.equal(containers.get('b1').sftp,true);
 await handler({update_id:4,message:{from:{id:123456789},chat:{id:123456789,type:'private'},text:'/unban alice'}});
 assert.equal(isUserBlocked(alice),false);assert.equal(containers.get('a1').project,false);assert.equal(containers.get('a1').sftp,false);assert.equal(containers.get('b1').project,true);
 await app.close();
});
