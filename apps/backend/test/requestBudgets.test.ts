import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerRequestBudgets} from '../src/requestBudgets.js';
import {registerErrorHandler} from '../src/errors.js';
import {connect} from 'node:net';

test('large uploads receive backpressure before parsing and release their slot',async()=>{
 const app=Fastify({bodyLimit:1024});
 registerErrorHandler(app);
 registerRequestBudgets(app);
 let enter!:()=>void,finish!:()=>void;
 const entered=new Promise<void>(resolve=>{enter=resolve;});
 const blocked=new Promise<void>(resolve=>{finish=resolve;});
 let calls=0;
 app.post('/upload',{bodyLimit:2*1024*1024},async()=>{
  calls++;
  if(calls===1){enter();await blocked;}
  return {ok:true};
 });
 app.post('/small',async()=>({ok:true}));
 app.get('/api/projects/:id/files',async()=>({ok:true}));
 const first=app.inject({method:'POST',url:'/upload',payload:{data:'test'}});
 try{
  await entered;
  const rejected=await app.inject({method:'POST',url:'/upload',payload:{data:'test'}});
  assert.equal(rejected.statusCode,503);
  assert.equal(rejected.headers['retry-after'],'2');
  assert.equal(rejected.json().error,'UPLOAD_BUSY');
  assert.equal((await app.inject({method:'POST',url:'/small',payload:{}})).statusCode,200);
  assert.equal((await app.inject('/api/projects/test/files?read=1')).statusCode,503);
  assert.equal((await app.inject('/api/projects/test/files')).statusCode,200);
  assert.equal(calls,1);
  finish();
  assert.equal((await first).statusCode,200);
  assert.equal((await app.inject({method:'POST',url:'/upload',payload:{}})).statusCode,200);
 }finally{finish();await first;await app.close();}
});

test('a timed-out partial upload releases admission for the next user',{timeout:3000},async()=>{
 const app=Fastify({requestTimeout:100,http:{connectionsCheckingInterval:10,headersTimeout:100}});
 registerRequestBudgets(app);
 let entered!:()=>void;
 const receiving=new Promise<void>(resolve=>{entered=resolve;});
 app.addHook('onRequest',async()=>{entered();});
 app.post('/upload',{bodyLimit:2*1024*1024},async()=>({ok:true}));
 await app.listen({host:'127.0.0.1',port:0});
 const address=app.server.address();
 assert.ok(address&&typeof address!=='string');
 const socket=connect(address.port,'127.0.0.1');
 let response='';
 socket.on('data',chunk=>{response+=chunk.toString();});
 const closed=new Promise<void>((resolve,reject)=>{socket.once('close',()=>resolve());socket.once('error',reject);});
 try{
  socket.write('POST /upload HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{');
  await receiving;
  assert.equal((await app.inject({method:'POST',url:'/upload',payload:{}})).statusCode,503);
  await closed;
  assert.match(response,/408 Request Timeout/);
  assert.equal((await app.inject({method:'POST',url:'/upload',payload:{}})).statusCode,200);
 }finally{socket.destroy();await app.close();}
});
