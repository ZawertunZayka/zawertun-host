import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import postgres from 'postgres';
import {SftpConfigurationStore,sftpConfigurationMigration} from '../src/sftpConfiguration.js';
const image='sha256:'+'a'.repeat(64),nextImage='sha256:'+'b'.repeat(64),networkId='c'.repeat(64),nextNetwork='d'.repeat(64);
const key='ssh-ed25519 AAAA fixture one',nextKey='ssh-rsa BBBB fixture two';
const conflict=(e:any)=>e.statusCode===409&&e.code==='SFTP_CONFIGURATION_CONFLICT';
const recovery=(e:any)=>e.statusCode===409&&e.code==='SFTP_CONFIGURATION_NEEDS_RECOVERY';

test('SFTP desired/applied configuration is private, generation-fenced and atomic across PostgreSQL pools',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true','requires explicitly disposable PostgreSQL');
 const settings={host:process.env.PG_HOST??'127.0.0.1',port:Number(process.env.PG_PORT??5432),username:process.env.PG_USER??'zawertun',database:process.env.PG_DATABASE??'zawertun',password:process.env.PG_PASSWORD,max:4,onnotice:()=>{}};
 const admin=postgres({...settings,max:1}),schema='sftp_config_'+randomUUID().replaceAll('-','');
 const first=postgres({...settings,connection:{search_path:schema}}),second=postgres({...settings,connection:{search_path:schema}});
 const a=new SftpConfigurationStore(first),b=new SftpConfigurationStore(second),owner=randomUUID(),other=randomUUID();
 const create=async({user=owner,runtime='php',mode='docker',status='running',port=null}:{user?:string;runtime?:string;mode?:string;status?:string;port?:number|null}={})=>{
  const id=randomUUID();await first`insert into projects(id,user_id,runtime,execution_mode,status,sftp_port) values(${id},${user},${runtime},${mode},${status},${port})`;return id;
 };
 try{
  await admin`create schema ${admin(schema)}`;
  await first.unsafe(`CREATE TABLE users(id uuid PRIMARY KEY,disabled boolean NOT NULL DEFAULT false,banned boolean NOT NULL DEFAULT false,banned_until timestamptz); CREATE TABLE projects(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users(id),runtime text NOT NULL,execution_mode text NOT NULL,status text NOT NULL,sftp_port integer);`);
  await first.unsafe(sftpConfigurationMigration);await first.unsafe(sftpConfigurationMigration);
  await first`insert into users(id) values(${owner}),(${other})`;
  const project=await create(),foreign=await create({user:other});
  await assert.rejects(a.begin(project,other,key,image,'zawertun-sftp',{networkId}),(e:any)=>e.statusCode===404&&e.code==='SFTP_CONFIGURATION_NOT_FOUND');
  await assert.rejects(a.begin(project,owner,key,image,'zawertun-sftp',{networkId:'wrong'}),(e:any)=>e.statusCode===400);
  assert.equal((await first`select count(*)::int as count from project_sftp_configuration`)[0].count,0);
  const attempts=await Promise.allSettled([a.begin(project,owner,key,image,'zawertun-sftp',{networkId}),b.begin(project,owner,key,image,'zawertun-sftp',{networkId})]);
  assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);assert.ok(attempts.some(r=>r.status==='rejected'&&recovery(r.reason)));
  const accepted=attempts.find(r=>r.status==='fulfilled');assert.ok(accepted?.status==='fulfilled');const claim=accepted.value;assert.equal(claim.port,null);
  const [pending]=await first`select * from project_sftp_configuration where project_id=${project}`;
  assert.equal(pending.desired_public_key,key);assert.equal(pending.expected_image_id,image);assert.equal(pending.expected_network_id,networkId);assert.equal(pending.state,'pending');assert.equal(pending.applied_public_key,null);
  await first`update project_sftp_configuration set updated_at=now()-interval '100 days' where project_id=${project}`;
  await assert.rejects(b.begin(project,owner,nextKey,nextImage,'zawertun-sftp',{networkId:nextNetwork}),recovery);
  await assert.rejects(a.complete(project,randomUUID(),'1'.repeat(64),22001),conflict);
  await assert.rejects(a.complete(foreign,claim.generation,'1'.repeat(64),22001),conflict);
  assert.equal((await first`select sftp_port from projects where id=${project}`)[0].sftp_port,null);
  await a.uncertain(project,randomUUID());assert.equal((await first`select state from project_sftp_configuration where project_id=${project}`)[0].state,'pending');
  const completion=await Promise.allSettled([a.complete(project,claim.generation,'1'.repeat(64),22001),b.complete(project,claim.generation,'2'.repeat(64),22002)]);
  assert.equal(completion.filter(r=>r.status==='fulfilled').length,1);assert.ok(completion.some(r=>r.status==='rejected'&&conflict(r.reason)));
  const [applied]=await first`select * from project_sftp_configuration where project_id=${project}`;
  assert.equal(applied.state,'applied');assert.equal(applied.applied_public_key,key);assert.equal(applied.applied_image_id,image);assert.equal(applied.applied_network_id,networkId);assert.equal((await first`select sftp_port from projects where id=${project}`)[0].sftp_port,applied.port);
  await b.complete(project,claim.generation,applied.container_id,applied.port);await a.uncertain(project,claim.generation);
  assert.equal((await first`select state from project_sftp_configuration where project_id=${project}`)[0].state,'applied');
  const rotation=await a.begin(project,owner,nextKey,nextImage,'zawertun-egress',{networkId:nextNetwork});assert.equal(rotation.port,applied.port);
  const [rotating]=await first`select * from project_sftp_configuration where project_id=${project}`;
  assert.equal(rotating.desired_public_key,nextKey);assert.equal(rotating.expected_network_id,nextNetwork);
  for(const field of ['applied_public_key','applied_image_id','applied_network_name','applied_network_id','container_id','port'])assert.equal(rotating[field],applied[field]);
  await a.uncertain(project,claim.generation);assert.equal((await first`select state from project_sftp_configuration where project_id=${project}`)[0].state,'pending');
  await a.uncertain(project,rotation.generation);await assert.rejects(a.complete(project,rotation.generation,'3'.repeat(64),22003),conflict);await assert.rejects(a.begin(project,owner,key,image,'zawertun-sftp',{networkId}),recovery);
  assert.equal((await first`select sftp_port from projects where id=${project}`)[0].sftp_port,applied.port);
  const duplicateContainer=await create(),duplicateClaim=await a.begin(duplicateContainer,owner,key,image,'zawertun-sftp',{networkId});
  await assert.rejects(a.complete(duplicateContainer,duplicateClaim.generation,applied.container_id,24001),(e:any)=>e.code==='SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN');
  assert.equal((await first`select sftp_port from projects where id=${duplicateContainer}`)[0].sftp_port,null);
  const revoked=await create(),revokedClaim=await a.begin(revoked,owner,key,image,'zawertun-sftp',{networkId});
  await first`update users set disabled=true where id=${owner}`;
  await assert.rejects(a.complete(revoked,revokedClaim.generation,'7'.repeat(64),24007),(e:any)=>e.code==='SFTP_CONFIGURATION_ACCOUNT_BLOCKED');
  assert.equal((await first`select state from project_sftp_configuration where project_id=${revoked}`)[0].state,'pending');
  assert.equal((await first`select sftp_port from projects where id=${revoked}`)[0].sftp_port,null);
  const account=await create();
  await assert.rejects(a.begin(account,owner,key,image,'zawertun-sftp',{networkId}),(e:any)=>e.statusCode===403);
  await assert.rejects(a.begin(account,owner,key,image,'zawertun-sftp',{networkId,restore:true}),(e:any)=>e.code==='SFTP_CONFIGURATION_SAVED_PORT_REQUIRED');
  assert.equal((await first`select count(*)::int as count from project_sftp_configuration where project_id=${account}`)[0].count,0);
  await first`update projects set sftp_port=23001,status='stopped' where id=${account}`;
  const restored=await a.begin(account,owner,key,image,'zawertun-sftp',{networkId,restore:true});assert.equal(restored.port,23001);await a.complete(account,restored.generation,'4'.repeat(64),23001);
  await first`update users set disabled=false,banned=true,banned_until=null where id=${owner}`;const ban=await create();
  await assert.rejects(a.begin(ban,owner,key,image,'zawertun-sftp',{networkId}),(e:any)=>e.statusCode===403);
  await first`update users set banned_until=now()-interval '1 second' where id=${owner}`;assert.ok((await a.begin(ban,owner,key,image,'zawertun-sftp',{networkId})).generation);await first`update users set banned=false where id=${owner}`;
  const legacy=await create({runtime:'static'});assert.ok((await a.begin(legacy,owner,key,image,'zawertun-sftp',{networkId})).generation);
  for(const status of ['creating','deleting','provision_failed','error','suspended']){const id=await create({status});await assert.rejects(a.begin(id,owner,key,image,'zawertun-sftp',{networkId}),(e:any)=>e.code==='SFTP_CONFIGURATION_PROJECT_STATE');}
  const lightweight=await create({runtime:'static',mode:'static'});await assert.rejects(a.begin(lightweight,owner,key,image,'zawertun-sftp',{networkId}),(e:any)=>e.code==='SFTP_CONFIGURATION_PROJECT_STATE');
  // Fail the projects update after configuration update; both must roll back.
  const atomic=await create(),atomicClaim=await a.begin(atomic,owner,key,image,'zawertun-sftp',{networkId});
  await first.unsafe(`CREATE FUNCTION reject_test_port() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.sftp_port=26002 THEN RAISE EXCEPTION 'PRIVATE SQL KEY fixture'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_test_port BEFORE UPDATE ON projects FOR EACH ROW EXECUTE FUNCTION reject_test_port();`);
  await assert.rejects(a.complete(atomic,atomicClaim.generation,'5'.repeat(64),26002),(e:any)=>e.code==='SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN'&&!String(e.stack).includes('PRIVATE SQL KEY')&&e.detail===undefined&&e.parameters===undefined);
  const [rolledBack]=await first`select * from project_sftp_configuration where project_id=${atomic}`;assert.equal(rolledBack.state,'pending');assert.equal(rolledBack.applied_public_key,null);assert.equal(rolledBack.container_id,null);assert.equal((await first`select sftp_port from projects where id=${atomic}`)[0].sftp_port,null);
  await a.complete(atomic,atomicClaim.generation,'5'.repeat(64),26003);await first`update projects set sftp_port=26004 where id=${atomic}`;
  await assert.rejects(a.begin(atomic,owner,key,image,'zawertun-sftp',{networkId}),(e:any)=>e.code==='SFTP_CONFIGURATION_DRIFT');
  const drift=await create(),driftClaim=await a.begin(drift,owner,key,image,'zawertun-sftp',{networkId});await first`update projects set user_id=${other} where id=${drift}`;await assert.rejects(a.complete(drift,driftClaim.generation,'6'.repeat(64),27001),conflict);
  const locked=await create(),lockedClaim=await a.begin(locked,owner,key,image,'zawertun-sftp',{networkId});
  let unlock!:()=>void,markLocked!:()=>void;const release=new Promise<void>(resolve=>{unlock=resolve}),ready=new Promise<void>(resolve=>{markLocked=resolve});
  const holding=first.begin(async tx=>{await tx`select project_id from project_sftp_configuration where project_id=${locked} for update`;markLocked();await release;});
  await ready;
  try{await assert.rejects(b.uncertain(locked,lockedClaim.generation),(e:any)=>e.code==='SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN');}finally{unlock();await holding;}
  assert.equal((await first`select state from project_sftp_configuration where project_id=${locked}`)[0].state,'pending');
  await first`delete from projects where id=${project}`;assert.equal((await first`select count(*)::int as count from project_sftp_configuration where project_id=${project}`)[0].count,0);await assert.rejects(a.complete(project,rotation.generation,'3'.repeat(64),22003),(e:any)=>e.code==='SFTP_CONFIGURATION_NOT_FOUND');
 }finally{await first.end();await second.end();await admin`drop schema if exists ${admin(schema)} cascade`;await admin.end();}
});
