import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizeUpdate,parseCommand,parseBanDuration,createBotHandler} from '../src/commands.mjs';

const owner='123456789';
const privateMessage=(text,id=123456789,updateId=10)=>({update_id:updateId,message:{from:{id},chat:{id,type:'private'},text}});

test('only the configured owner ID in its private chat is authorized',()=>{
 assert.equal(authorizeUpdate(privateMessage('/status'),owner),true);
 assert.equal(authorizeUpdate(privateMessage('/status',9),owner),false);
 assert.equal(authorizeUpdate({update_id:1,message:{from:{id:123456789},chat:{id:-55,type:'group'},text:'/status'}},owner),false);
});

test('command parsing rejects unknown and malformed commands',()=>{
 assert.deepEqual(parseCommand('/status'),{name:'status',args:[]});
 assert.equal(parseCommand('/sudo rm -rf /'),null);
 assert.equal(parseCommand('status'),null);
 assert.equal(parseCommand('/ban'),null);
 assert.equal(parseCommand('/reply bad answer'),null);
 assert.deepEqual(parseCommand('/reply 123e4567-e89b-42d3-a456-426614174000 Proszę o pomoc'),{name:'reply',args:['123e4567-e89b-42d3-a456-426614174000','Proszę o pomoc']});
 assert.deepEqual(parseCommand('/inbox'),{name:'inbox',args:[]});
});

test('ban duration parser bounds temporary bans and supports permanent bans',()=>{
 assert.equal(parseBanDuration('permanent').until,null);
 assert.equal(parseBanDuration('2h',new Date('2026-09-24T12:00:00Z')).until,'2026-09-24T14:00:00.000Z');
 assert.throws(()=>parseBanDuration('366d'),/blokady|duration/i);
 assert.throws(()=>parseBanDuration('0m'),/blokady|duration/i);
});

test('unauthorized updates never call the Host API or send replies',async()=>{
 let apiCalls=0,telegramCalls=0;const handler=createBotHandler({ownerId:owner,api:{request:async()=>{apiCalls++;}},telegram:{sendMessage:async()=>{telegramCalls++;},answerCallbackQuery:async()=>{telegramCalls++;}}});
 await handler(privateMessage('/users',456));
 assert.equal(apiCalls,0);assert.equal(telegramCalls,0);
});

test('Telegram owner can reply to a site support conversation',async()=>{
 const calls=[],messages=[];const handler=createBotHandler({ownerId:owner,api:{request:async(method,path,body)=>{calls.push({method,path,body});return {ok:true,username:'learner'};}},telegram:{sendMessage:async(chatId,text)=>messages.push({chatId,text}),answerCallbackQuery:async()=>{} }});
 await handler(privateMessage('/reply 123e4567-e89b-42d3-a456-426614174000 Witam, już sprawdzam.',123456789));
 assert.deepEqual(calls[0],{method:'POST',path:'/support/123e4567-e89b-42d3-a456-426614174000/reply',body:{message:'Witam, już sprawdzam.'}});
 assert.match(messages[0].text,/learner/);
});

test('ban confirmation is bound to the owner private chat and consumed once',async()=>{
 const apiCalls=[];const messages=[];const callbacks=[];
 const handler=createBotHandler({ownerId:owner,api:{request:async(method,path,body)=>{apiCalls.push({method,path,body});if(path.endsWith('/users/search'))return {users:[{id:'123e4567-e89b-42d3-a456-426614174000',username:'learner',role:'user',projects:[]}]};return {ok:true,stoppedProjects:1,stopFailures:0};}},telegram:{sendMessage:async(chatId,text,options)=>messages.push({chatId,text,options}),answerCallbackQuery:async(id,text)=>callbacks.push({id,text})},now:()=>new Date('2026-09-24T12:00:00Z')});
 await handler(privateMessage('/ban learner 10m test',undefined,31));
 const data=messages[0].options.reply_markup.inline_keyboard[0][0].callback_data;
 await handler({update_id:32,callback_query:{id:'forged',from:{id:17},message:{chat:{id:17,type:'private'}},data}});
 assert.equal(apiCalls.filter(x=>x.path.endsWith('/ban')).length,0);
 await handler({update_id:33,callback_query:{id:'owner-callback',from:{id:123456789},message:{chat:{id:123456789,type:'private'}},data}});
 assert.equal(apiCalls.filter(x=>x.path.endsWith('/ban')).length,1);
 assert.equal(apiCalls.at(-1).body.until,'2026-09-24T12:10:00.000Z');
 await handler({update_id:34,callback_query:{id:'replay',from:{id:123456789},message:{chat:{id:123456789,type:'private'}},data}});
 assert.equal(apiCalls.filter(x=>x.path.endsWith('/ban')).length,1);
});
