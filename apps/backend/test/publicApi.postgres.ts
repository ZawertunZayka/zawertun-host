import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import {migrate,sql} from '../src/db.js';
import {registerErrorHandler} from '../src/errors.js';
import {registerPublicApi} from '../src/publicApi.js';

test('abuse reports remain private and can be resolved only by administrators',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 const app=Fastify();
 registerErrorHandler(app);
 const userId=randomUUID(),projectId=randomUUID(),adminId=randomUUID();
 const hostname='fixture-'+projectId.slice(0,8)+'.example.test';
 app.addHook('onRequest',async(req:any)=>{
  req.user={id:req.headers['test-admin']==='true'?adminId:userId,role:req.headers['test-admin']==='true'?'admin':'user'};
 });
 registerPublicApi(app);
 try{
  await migrate();
  for(const id of [userId,adminId]){
   await sql`insert into users(id,username,email,password_hash) values
    (${id},${'user_'+id.slice(0,8)},${id+'@example.test'},'fixture-only')`;
  }
  await sql`insert into projects(id,user_id,name,slug,runtime) values
   (${projectId},${userId},'Reported site',${'site-'+projectId.slice(0,8)},'static')`;
  await sql`insert into domains(id,project_id,hostname) values(${randomUUID()},${projectId},${hostname})`;
  const report={url:'https://'+hostname+'/suspicious',category:'phishing',description:'Reproducible report containing sufficient information.',email:'reporter@example.test'};
  const created=await app.inject({method:'POST',url:'/api/public/abuse',payload:report});
  assert.equal(created.statusCode,201);
  const id=created.json().id;
  assert.equal((await app.inject({url:'/api/admin/abuse'})).statusCode,403);
  const foreign=await app.inject({method:'POST',url:'/api/public/abuse',payload:{...report,url:'https://foreign.example.test/'}});
  assert.equal(foreign.statusCode,400);
  const injected=await app.inject({method:'POST',url:'/api/public/abuse',payload:{...report,url:'http://127.0.0.1:1234/'}});
  assert.equal(injected.statusCode,400);
  const patch={status:'resolved',adminNote:'Reviewed and removed.'};
  assert.equal((await app.inject({method:'PATCH',url:'/api/admin/abuse/'+id,payload:patch})).statusCode,403);
  const updated=await app.inject({method:'PATCH',url:'/api/admin/abuse/'+id,payload:patch,headers:{'test-admin':'true'}});
  assert.equal(updated.statusCode,200);
  const [stored]=await sql`select status,admin_note from abuse_reports where id=${id}`;
  assert.equal(stored.status,'resolved');
  assert.equal(stored.admin_note,patch.adminNote);
  const [audit]=await sql`select user_id from audit_logs where action=${'abuse.resolved:'+id}`;
  assert.equal(audit.user_id,adminId);
  const privateList=await app.inject({url:'/api/admin/abuse',headers:{'test-admin':'true'}});
  assert.equal(privateList.json()[0].reporter_email,report.email);
 }finally{
  await app.close();
  await sql.end();
 }
});
