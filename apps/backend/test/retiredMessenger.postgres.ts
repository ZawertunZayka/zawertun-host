import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import {migrate,sql,maria} from '../src/db.js';
import {routes} from '../src/routes.js';

test('removed chat and calls have no API and migrations preserve historical data',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 const app=Fastify();
 await app.register(websocket);
 app.addHook('onRequest',async(req:any)=>{req.user={id:randomUUID(),role:'user'};});
 try{
  await migrate();
  const [{table}]=await sql`select to_regclass('public.messenger_messages') as table`;
  assert.equal(table,null,'a fresh install must not create chat tables');
  // This fixture represents historical data from an earlier release.
  await sql`create table messenger_messages(id uuid primary key,body text not null)`;
  const id=randomUUID();
  await sql`insert into messenger_messages values(${id},'Preserve historical message')`;
  await migrate();
  const [preserved]=await sql`select body from messenger_messages where id=${id}`;
  assert.equal(preserved.body,'Preserve historical message');
  await routes(app);
  for(const method of ['GET','POST','DELETE'] as const){
   for(const path of ['/conversations','/calls','/heartbeat','/push-config','/push-subscriptions','/attachments/'+id]){
    const response=await app.inject({method,url:'/api/messenger'+path});
    assert.equal(response.statusCode,404,method+' '+path);
   }
  }
 }finally{await app.close();await sql.end();await maria.end();}
});
