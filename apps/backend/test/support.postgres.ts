import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import {migrate,sql} from '../src/db.js';
import {registerSupportWebApi} from '../src/supportWebApi.js';

test('support remains available with independent and atomic account quotas',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 const ids=[randomUUID(),randomUUID()];
 const app=Fastify();
 app.addHook('onRequest',async(req:any)=>{req.user={id:req.headers['test-actor']};});
 registerSupportWebApi(app);
 const send=(actor:string)=>app.inject({method:'POST',url:'/api/support/messages',headers:{'test-actor':actor},payload:{message:'Support request'}});
 try{
  await migrate();
  for(const id of ids){
   await sql`insert into users(id,username,email,password_hash) values
    (${id},${'user_'+id.slice(0,8)},${id+'@example.test'},'fixture-only')`;
  }
  const supportId=randomUUID();
  await sql`insert into support_conversations(id,user_id) values(${supportId},${ids[0]})`;
  await sql`insert into support_messages(id,conversation_id,sender,body)
   select gen_random_uuid(),${supportId},'user','fixture' from generate_series(1,999)`;
  const raced=await Promise.all([send(ids[0]),send(ids[0])]);
  assert.deepEqual(raced.map(response=>response.statusCode).sort(),[200,409]);
  assert.equal((await send(ids[1])).statusCode,200);
  const own=await app.inject({url:'/api/support/messages',headers:{'test-actor':ids[1]}});
  assert.equal(own.json().messages.length,1);
  assert.equal(own.json().messages[0].body,'Support request');
 }finally{await app.close();await sql.end();}
});
