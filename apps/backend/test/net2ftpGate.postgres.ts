import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import {migrate,sql,maria} from '../src/db.js';
import {routes} from '../src/routes.js';
import {net2FtpEnabled} from '../src/config.js';

test('Net2FTP release gate rejects start and frame authorization while preserving ownership boundaries',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 assert.equal(net2FtpEnabled,false);
 const app=Fastify();
 const owner=randomUUID(),foreign=randomUUID(),project=randomUUID();
 await app.register(websocket);
 app.addHook('onRequest',async(req:any)=>{req.user={id:req.headers['test-foreign']?foreign:owner,role:'user'};});
 try{
  await migrate();
  await sql`insert into users(id,username,email,password_hash) values
   (${owner},${'owner_'+owner.slice(0,8)},${owner+'@example.test'},'fixture-only'),
   (${foreign},${'other_'+foreign.slice(0,8)},${foreign+'@example.test'},'fixture-only')`;
  await sql`insert into projects(id,user_id,name,slug,runtime,execution_mode,status) values
   (${project},${owner},'Net2FTP gate fixture',${'gate-'+project.slice(0,8)},'static','static','running')`;
  await routes(app);
  const wp=await app.inject({method:'POST',url:'/api/projects',payload:{
   name:'Blog',slug:'szkolny-blog',runtime:'php',wordpress:{login:'redaktor',password:randomUUID(),email:'admin@example.org'}
  }});
  assert.equal(wp.statusCode,409);
  assert.equal(wp.json().message,'WORDPRESS_DISABLED');
  assert.equal((await sql`select count(*)::int as count from projects where user_id=${owner}`)[0].count,1);
  for(const [method,suffix] of [['POST','/net2ftp'],['GET','/net2ftp/authorize']] as const){
   const own=await app.inject({method,url:'/api/projects/'+project+suffix});
   assert.equal(own.statusCode,503);
   assert.deepEqual(own.json(),{error:'NET2FTP_UNAVAILABLE'});
   const other=await app.inject({method,url:'/api/projects/'+project+suffix,headers:{'test-foreign':'true'}});
   assert.equal(other.statusCode,404);
  }
  const state=await app.inject({url:'/api/projects/'+project});
  assert.equal(state.statusCode,200);
  assert.equal(state.json().net2ftp_enabled,false);
 }finally{await app.close();await sql.end();await maria.end();}
});
