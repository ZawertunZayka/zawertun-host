import {test} from 'node:test';
import assert from 'node:assert/strict';
import argon2 from 'argon2';
import {createPasswordBudget,hashPassword,verifyPassword} from '../src/passwords.js';

test('password budget is FIFO, bounded and starts only one native job',async()=>{
 const run=createPasswordBudget(2);
 const started:number[]=[];
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const first=run(async()=>{started.push(1);await hold;return 1;});
 const second=run(async()=>{started.push(2);return 2;});
 const third=run(async()=>{started.push(3);return 3;});
 await assert.rejects(run(async()=>4),(error:any)=>error.statusCode===503&&error.message==='PASSWORD_BUSY');
 assert.deepEqual(started,[1]);
 release();
 assert.deepEqual(await Promise.all([first,second,third]),[1,2,3]);
 assert.deepEqual(started,[1,2,3]);
});

test('password budget releases a failed job and rejects excess work without running it',async()=>{
 const run=createPasswordBudget(0);
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const first=run(async()=>{await hold;throw new Error('native failure');});
 const failure=assert.rejects(first,/native failure/);
 await assert.rejects(run(async()=>{assert.fail('rejected work must not start');}),/PASSWORD_BUSY/);
 release();
 await failure;
 assert.equal(await run(async()=>true),true);
 assert.throws(()=>createPasswordBudget(-1));
});

test('new passwords use Argon2id and existing 64/128 MiB hashes remain valid',async()=>{
 const password='Independent hosting password 42!';
 const current=await hashPassword(password);
 assert.match(current,/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
 assert.equal(await verifyPassword(current,password),true);
 assert.equal(await verifyPassword(current,'wrong password'),false);
 assert.equal(await verifyPassword('malformed historical hash',password),false);
 for(const memoryCost of [65536,131072]){
  const historical=await argon2.hash(password,{type:argon2.argon2id,memoryCost,timeCost:2,parallelism:1});
  assert.equal(await verifyPassword(historical,password),true);
  assert.equal(await verifyPassword(historical,'wrong password'),false);
 }
});
