import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerRequestBudgets} from '../src/requestBudgets.js';

test('large uploads receive backpressure before parsing and release their slot',async()=>{
 const app=Fastify({bodyLimit:1024});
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
 const first=app.inject({method:'POST',url:'/upload',payload:{data:'test'}});
 try{
  await entered;
  const rejected=await app.inject({method:'POST',url:'/upload',payload:{data:'test'}});
  assert.equal(rejected.statusCode,503);
  assert.equal(rejected.headers['retry-after'],'2');
  assert.equal((await app.inject({method:'POST',url:'/small',payload:{}})).statusCode,200);
  assert.equal(calls,1);
  finish();
  assert.equal((await first).statusCode,200);
  assert.equal((await app.inject({method:'POST',url:'/upload',payload:{}})).statusCode,200);
 }finally{finish();await first;await app.close();}
});
