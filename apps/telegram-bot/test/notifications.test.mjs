import test from 'node:test';
import assert from 'node:assert/strict';
import {deliverSecurityEvents,deliverSupportMessages} from '../src/notifications.mjs';

test('alerts contain only source, time window and attempt count, then acknowledge',async()=>{
 const calls=[],messages=[];const api={request:async(method,path,body)=>{calls.push({method,path,body});if(method==='GET')return {events:[{source:'host',windowStart:'2026-09-24T12:00:00.000Z',attemptCount:3,ids:['opaque-1'],password:'must-not-send',ip:'must-not-send'}]};return {acknowledged:1};}};
 await deliverSecurityEvents({api,telegram:{sendMessage:async(chatId,text)=>messages.push({chatId,text})},ownerChat:123});
 assert.equal(messages.length,1);assert.equal(messages[0].chatId,123);assert.match(messages[0].text,/3/);assert.equal(messages[0].text.includes('must-not-send'),false);
 assert.deepEqual(calls[1],{method:'POST',path:'/security-events/ack',body:{ids:['opaque-1']}});
});

test('failed Telegram delivery leaves alerts unacknowledged for retry',async()=>{
 const calls=[];const api={request:async(method,path,body)=>{calls.push({method,path,body});return {events:[{source:'skarbnik',windowStart:'2026-09-24T12:00:00.000Z',attemptCount:1,ids:['opaque-2']}]};}};
 await assert.rejects(()=>deliverSecurityEvents({api,telegram:{sendMessage:async()=>{throw Error('offline');}},ownerChat:123}),/offline/);
 assert.equal(calls.some(x=>x.path.endsWith('/ack')),false);
});

test('support notifications send the conversation ID and acknowledge only after delivery',async()=>{
 const calls=[],messages=[];const api={request:async(method,path,body)=>{calls.push({method,path,body});if(method==='GET')return {messages:[{conversationId:'123e4567-e89b-42d3-a456-426614174000',messageId:'123e4567-e89b-42d3-a456-426614174001',username:'student',body:'Problem with PHP',createdAt:'2026-09-24T12:00:00Z',email:'private@example.com'}]};return {acknowledged:1};}};
 await deliverSupportMessages({api,telegram:{sendMessage:async(chatId,text)=>messages.push({chatId,text})},ownerChat:123});
 assert.equal(messages.length,1);assert.match(messages[0].text,/\/reply 123e4567-e89b-42d3-a456-426614174000/);assert.equal(messages[0].text.includes('private@example.com'),false);
 assert.deepEqual(calls[1],{method:'POST',path:'/support/ack',body:{ids:['123e4567-e89b-42d3-a456-426614174001']}});
});

test('failed support delivery does not acknowledge the message',async()=>{
 const calls=[];const api={request:async(method,path)=>{calls.push({method,path});return {messages:[{conversationId:'123e4567-e89b-42d3-a456-426614174000',messageId:'123e4567-e89b-42d3-a456-426614174001',username:'student',body:'Help',createdAt:'2026-09-24T12:00:00Z'}]};}};
 await assert.rejects(()=>deliverSupportMessages({api,telegram:{sendMessage:async()=>{throw Error('offline');}},ownerChat:123}),/offline/);
 assert.equal(calls.some(x=>x.path.endsWith('/ack')),false);
});
