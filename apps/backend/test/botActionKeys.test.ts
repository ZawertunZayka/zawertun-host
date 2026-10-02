import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createIdempotentActionRunner} from '../src/botActionKeys.js';

function store(){const records=new Map<string,any>();return {records,get:async(key:string)=>records.get(key),begin:async(key:string,action:string)=>records.set(key,{action,complete:false}),complete:async(key:string,result:unknown)=>records.set(key,{...records.get(key),complete:true,result})};}

test('completed action key returns the original result without repeating effects',async()=>{
 const state=store();const runner=createIdempotentActionRunner(state);let effects=0;
 const execute=async()=>({ok:true,count:++effects});
 assert.deepEqual(await runner.run('key-1','unban',execute),{ok:true,count:1});
 assert.deepEqual(await runner.run('key-1','unban',execute),{ok:true,count:1});
 assert.equal(effects,1);
});

test('partial action stays retryable using the same key',async()=>{
 const state=store();const runner=createIdempotentActionRunner(state);let attempt=0;
 const execute=async()=>({ok:++attempt===2});
 assert.deepEqual(await runner.run('key-2','ban',execute,result=>result.ok),{ok:false});
 assert.deepEqual(await runner.run('key-2','ban',execute,result=>result.ok),{ok:true});
 assert.equal(attempt,2);
});

test('idempotency key cannot be reused for a different mutation',async()=>{
 const state=store();const runner=createIdempotentActionRunner(state);
 await runner.run('key-3','role',async()=>({ok:true}));
 await assert.rejects(()=>runner.run('key-3','ban',async()=>({ok:true})),/different action/i);
});
