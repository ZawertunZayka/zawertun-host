import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectDiskReader} from '../src/projectDiskUsage.js';
test('account project listing reads its aggregate once, without caching across requests',async()=>{
 const calls:object[]=[];let used=10;
 const input={actorId:'owner',role:'user',mode:'account' as const,request:async(body:object)=>{calls.push(body);return {used}}};
 const read=projectDiskReader(input);
 const values=await Promise.all(Array.from({length:5},(_,i)=>read({id:String(i),user_id:'owner'})));
 assert.equal(calls.length,1);assert.deepEqual(calls[0],{op:'account-usage',account:'owner'});
 assert.ok(values.every(value=>value.used===10));
 used=20;assert.deepEqual(await projectDiskReader(input)({id:'0',user_id:'owner'}),{used:20});assert.equal(calls.length,2);
});
test('membership cannot observe the owner aggregate even after an owned read',async()=>{
 let calls=0;
 const read=projectDiskReader({actorId:'member',role:'user',mode:'account',request:async()=>{calls++;return {used:10}}});
 await read({id:'mine',user_id:'member'});
 assert.equal(await read({id:'shared',user_id:'another-owner'}),null);assert.equal(calls,1);
});
test('admin foreign reads and legacy reads keep project-scoped transport checks',async()=>{
 const calls:object[]=[];const request=async(body:object)=>{calls.push(body);return {used:1}};
 await projectDiskReader({actorId:'admin',role:'admin',mode:'account',request})({id:'foreign',user_id:'other'});
 const legacy=projectDiskReader({actorId:'owner',role:'user',mode:'project',request});
 await legacy({id:'one',user_id:'owner'});await legacy({id:'two',user_id:'owner'});
 assert.deepEqual(calls,[{op:'usage',id:'foreign'},{op:'usage',id:'one'},{op:'usage',id:'two'}]);
});
test('a failed account read remains unavailable for the request instead of retrying per project',async()=>{
 let calls=0;const read=projectDiskReader({actorId:'owner',role:'user',mode:'account',request:async()=>{calls++;throw new Error('unavailable')}});
 assert.equal(await read({id:'one',user_id:'owner'}),null);assert.equal(await read({id:'two',user_id:'owner'}),null);assert.equal(calls,1);
});
