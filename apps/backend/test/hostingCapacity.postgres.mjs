// Run only against an empty, disposable database. The harness discards the
// whole cluster. No cleanup SQL is allowed against an existing installation.
import test from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import {auth,owned} from '../src/auth.ts';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {seedUsers,workload} from '../../../tests/site-load-wave.mjs';
import {CURRENT_TERMS_VERSION} from '../src/terms.ts';
import {config} from '../src/config.ts';
import {migrate,sql} from '../src/db.ts';
import {occupiedCapacity} from '../src/projectRequestCore.ts';
import {readProjectCapacity,reserveProject} from '../src/projectCapacity.ts';

test('admit 300 school fixtures and reserve 200 static + 100 PHP slots in PostgreSQL',async t=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 assert.ok(config.PG_HOST==='127.0.0.1'||config.PG_HOST.startsWith('/tmp/zh-'));
 assert.equal(process.env.STORAGE_MODE,'account');
 assert.equal(config.MAX_USERS,300);
 assert.equal(config.MAX_PROJECTS,2);
 assert.equal(config.USER_STORAGE_MB,512);
 assert.equal(config.PROJECT_STORAGE_MB,512);
 const limits={total:config.MAX_TOTAL_PROJECTS,static:config.MAX_STATIC_PROJECTS,php:config.MAX_PHP_PROJECTS};
 assert.deepEqual(limits,{total:300,static:200,php:100});
 try{
  const [inventory]=await sql`select count(*)::int as n from pg_class where relnamespace='public'::regnamespace`;
  assert.equal(inventory.n,0,'requires an empty public schema');
  await migrate();
  const accounts=workload('mixed').projects.map(({runtime},i)=>({
   id:randomUUID(),runtime,username:'load_'+i,email:'load_'+i+'@example.test',token:randomBytes(32).toString('hex')
  }));
  const cohort=accounts.map(a=>a.id);
  const seed=rows=>sql.begin(tx=>seedUsers(tx,config,rows,CURRENT_TERMS_VERSION,createHash,cohort));
  const start=performance.now();
  assert.deepEqual(await Promise.all([seed(accounts.slice(0,150)),seed(accounts.slice(150))]),[true,true]);
  assert.equal(await seed([{...accounts[0],id:randomUUID(),username:'overflow',email:'overflow@example.test'}]),false);
  const [users]=await sql`select count(distinct u.id)::int as n,count(s.id)::int as sessions
    from users u join sessions s on s.user_id=u.id where u.max_projects=2`;
  assert.equal(users.n,300);
  assert.equal(users.sessions,300);
  const seeded=performance.now();
  const reserve=(a,runtime=a.runtime)=>reserveProject(sql,{
   ownerId:a.id,name:'Fixture',slug:'test-'+randomUUID(),runtime,
   executionMode:runtime==='static'?'static':'docker',memoryMb:128,userStorageMb:512,projectStorageMb:512
  },limits);
  const sameOwner=await Promise.allSettled(['static','php','static'].map(type=>reserve(accounts[0],type)));
  assert.equal(sameOwner.filter(r=>r.status==='fulfilled').length,2);
  assert.equal(sameOwner.filter(r=>r.status==='rejected'&&r.reason.message==='Project quota reached').length,1);
  assert.equal((await occupiedCapacity(sql)).project_storage_mb,512);
  await sql`delete from projects where user_id=${accounts[0].id}`;
  const startReservations=performance.now();
  const projects=await Promise.all(accounts.map(a=>reserve(a)));
  const reserved=performance.now();
  assert.equal(new Set(projects.map(p=>p.user_id)).size,300);
  assert.ok(projects.every((p,i)=>p.user_id===accounts[i].id&&p.status==='creating'&&p.storage_mb===512));
  const full=await readProjectCapacity(sql,limits);
  for(const [name,n] of Object.entries(limits)){
   assert.equal(full[name].used,n);
   assert.equal(full[name].available,0);
  }
  await sql`update projects set status='stopped' where runtime='php'`;
  assert.deepEqual(await readProjectCapacity(sql,limits),full);
  await sql`update projects set status='stopped' where runtime='static'`;
  await checkIsolation(accounts,projects);
  await Promise.all(accounts.slice(0,30).map((a,i)=>assert.rejects(
   reserve(a,i%2?'static':'php'),{code:'PROJECT_TYPE_CAPACITY_REACHED'})));
  // Return one test-only reservation of each type, then race for both slots.
  const removed=await sql`delete from projects where id in (${projects[0].id},${projects[299].id}) returning id`;
  assert.equal(removed.length,2);
  const race=await Promise.allSettled(accounts.slice(1,51).map((a,i)=>reserve(a,i%2?'static':'php')));
  assert.equal(race.filter(r=>r.status==='fulfilled').length,2);
  assert.equal(race.filter(r=>r.status==='rejected'&&r.reason.code==='PROJECT_TYPE_CAPACITY_REACHED').length,48);
  assert.deepEqual(await readProjectCapacity(sql,limits),full);
  // Rehearse a legacy 5-site account and an individually restricted owner.
  await sql`update users set max_projects=5 where id=${accounts[1].id}`;
  await sql`update users set max_projects=1 where id=${accounts[2].id}`;
  await migrate();
  await migrate();
  const caps=await sql`select id,max_projects from users where id in (${accounts[1].id},${accounts[2].id})`;
  assert.equal(caps.find(u=>u.id===accounts[1].id).max_projects,2);
  assert.equal(caps.find(u=>u.id===accounts[2].id).max_projects,1);
  const [history]=await sql`select count(*)::int as n from audit_logs where action='system.project_limit:2'`;
  assert.equal(history.n,1);
  assert.deepEqual(await readProjectCapacity(sql,limits),full);
  t.diagnostic(JSON.stringify({users:users.n,static:full.static.used,php:full.php.used,
    seedMs:Math.round(seeded-start),reserveMs:Math.round(reserved-startReservations),raceRejected:48}));
 }finally{await sql.end();}
});

// Use the actual Fastify session hook and project authorization helper. These
// are in-process API checks, not network timings or a Microsoft sign-in flow.
async function checkIsolation(accounts,projects){
 const app=Fastify();
 try{
  await app.register(cookie);
  await auth(app);
  const request=(a,url,method='GET')=>app.inject({method,url,
   headers:{origin:config.LOCAL_ORIGIN},cookies:{'__Host-zh':a.token}});
  const sessionIds=await Promise.all(accounts.map(async(a,i)=>{
   const me=await request(a,'/api/me');
   assert.equal(me.statusCode,200);
   assert.equal(me.headers['cache-control'],'no-store');
   const user=me.json();
   assert.equal(user.id,a.id);
   assert.equal(user.email,a.email);
   assert.ok(!Object.hasOwn(user,'password_hash'));
   const list=await request(a,'/api/me/sessions');
   assert.equal(list.statusCode,200);
   const sessions=list.json();
   assert.equal(sessions.length,1);
   assert.equal(sessions[0].current,true);
   const open=project=>owned({user,params:{id:project.id}},'files');
   assert.equal((await open(projects[i])).user_id,a.id);
   await assert.rejects(open(projects[(i+1)%accounts.length]),{statusCode:404});
   return sessions[0].id;
  }));
  assert.equal(new Set(sessionIds).size,accounts.length);
  await Promise.all(accounts.map(async(a,i)=>{
   const other=sessionIds[(i+1)%accounts.length];
   assert.equal((await request(a,'/api/me/sessions/'+other,'DELETE')).statusCode,404);
  }));
  const [remaining]=await sql`select count(*)::int as n from sessions`;
  assert.equal(remaining.n,accounts.length);
 }finally{await app.close();}
}
