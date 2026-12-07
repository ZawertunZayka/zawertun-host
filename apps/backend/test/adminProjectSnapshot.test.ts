import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {adminProjectSnapshots} from '../src/adminProjectSnapshot.js';

test('hundreds of projects and overlapping admin requests share two slots and keep input order',async()=>{
 let active=0,peak=0;
 const snapshot=async(index:number)=>{
  active++;peak=Math.max(active,peak);
  try{
   // Different durations force completion order to differ from project order.
   await delay(index%3===0?2:1);
   return {id:index,disk:index===17?null:{used:index}};
  }finally{active--;}
 };
 const first=Array.from({length:300},(_,index)=>index);
 const second=Array.from({length:20},(_,index)=>index+300);
 const [a,b]=await Promise.all([adminProjectSnapshots(first,snapshot),adminProjectSnapshots(second,snapshot)]);
 assert.equal(peak,2);
 assert.deepEqual(a.map(project=>project.id),first);
 assert.deepEqual(b.map(project=>project.id),second);
 assert.equal(a[17].disk,null);
 assert.deepEqual(a[18].disk,{used:18});
 assert.equal(active,0);
});

test('an error releases capacity for a later request',async()=>{
 await assert.rejects(adminProjectSnapshots([1],async()=>{throw new Error('status unavailable');}),/status unavailable/);
 assert.deepEqual(await adminProjectSnapshots([1,2],async value=>value*2),[2,4]);
 assert.deepEqual(await adminProjectSnapshots([],async value=>value),[]);
});
