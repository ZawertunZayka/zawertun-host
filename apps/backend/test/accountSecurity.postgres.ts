import {randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import argon2 from 'argon2';
import {auth,hashToken} from '../src/auth.js';
import {encrypt,migrate,sql} from '../src/db.js';
import {CURRENT_TERMS_VERSION} from '../src/terms.js';
import {codeForStep} from '../src/totp.js';

test('password reset and TOTP enforce database-backed session boundaries',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 assert.equal(process.env.ADMIN_TOTP_REQUIRED,'true');
 const app=Fastify();
 const suffix=randomBytes(4).toString('hex');
 const owner={id:randomUUID(),username:'u_'+suffix,email:'u_'+suffix+'@example.test'};
 const stranger={id:randomUUID(),username:'v_'+suffix,email:'v_'+suffix+'@example.test'};
 const administrator={id:randomUUID(),username:'a_'+suffix,email:'a_'+suffix+'@example.test'};
 const key=randomBytes(20);
 const password=randomBytes(12).toString('hex');
 const newPassword=randomBytes(12).toString('hex');
 const token=randomBytes(32).toString('base64url');
 const expired=randomBytes(32).toString('base64url');
 const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/auth/'+path,payload,headers:{origin:'https://localhost:8443'}});
 const login=async(username:string,pass=password,otp?:string)=>post('login',{identifier:username,password:pass,otp});
 const session=(response:Awaited<ReturnType<typeof login>>)=>{
  assert.equal(response.statusCode,200);
  return response.cookies.find(value=>value.name==='__Host-zh')!.value;
 };
 const getSessions=(value:string)=>app.inject({method:'GET',url:'/api/me/sessions',cookies:{'__Host-zh':value}});
 const revoke=(value:string,id:string)=>app.inject({
  method:'DELETE',url:'/api/me/sessions/'+id,cookies:{'__Host-zh':value},headers:{origin:'https://localhost:8443'},
 });
 try{
  await migrate();
  await migrate();
  await app.register(cookie);
  await auth(app);
  const digest=await argon2.hash(password);
  for(const [account,role] of [[owner,'user'],[stranger,'user'],[administrator,'admin']] as const){
   await sql`insert into users(id,username,email,password_hash,email_verified,role,terms_version)
    values(${account.id},${account.username},${account.email},${digest},true,${role},${CURRENT_TERMS_VERSION})`;
  }
  await sql`insert into admin_totp(user_id,encrypted_key) values(${administrator.id},${encrypt(key.toString('hex'))})`;
  await sql`insert into password_reset_tokens(user_id,token_hash,expires_at) values
   (${owner.id},${hashToken(token)},now()+interval '30 minutes'),
   (${stranger.id},${hashToken(expired)},now()-interval '30 minutes')`;

  const current=session(await login(owner.username));
  const other=session(await login(owner.username));
  const foreign=session(await login(stranger.username));
  await sql`update users set terms_version=null where id=${owner.id}`;
  const acceptTerms=()=>app.inject({method:'POST',url:'/api/me/accept-terms',
   cookies:{'__Host-zh':current},headers:{origin:'https://localhost:8443'},payload:{termsVersion:CURRENT_TERMS_VERSION}});
  assert.deepEqual((await Promise.all([acceptTerms(),acceptTerms()])).map(response=>response.statusCode),[200,200]);
  await acceptTerms();
  const [{count:acceptances}]=await sql`select count(*)::int as count from audit_logs
   where user_id=${owner.id} and action=${'terms.accepted:'+CURRENT_TERMS_VERSION}`;
  assert.equal(acceptances,1,'repeated requests cannot flood the terms audit log');
  const list=(await getSessions(current)).json();
  assert.equal(list.length,2);
  assert.equal(list.filter((row:{current:boolean})=>row.current).length,1);
  assert.deepEqual(Object.keys(list[0]).sort(),['created_at','current','expires_at','id']);
  const otherId=list.find((row:{current:boolean})=>!row.current).id;
  assert.equal((await revoke(foreign,otherId)).statusCode,404);
  assert.equal((await revoke(current,otherId)).statusCode,200);
  assert.equal((await getSessions(other)).statusCode,401);

  const old=await post('password/reset',{token:expired,password:newPassword});
  assert.equal(old.statusCode,400);
  const attempts=await Promise.all([
   post('password/reset',{token,password:newPassword}),
   post('password/reset',{token,password:newPassword}),
  ]);
  assert.deepEqual(attempts.map(result=>result.statusCode).sort(),[200,400]);
  assert.equal((await getSessions(current)).statusCode,401);
  assert.equal((await getSessions(foreign)).statusCode,200);
  assert.equal((await login(owner.username)).statusCode,401);
  session(await login(owner.username,newPassword));

  const challenge=await login(administrator.username);
  assert.equal(challenge.statusCode,403);
  assert.equal(challenge.json().message,'ADMIN_TOTP_REQUIRED');
  assert.equal(challenge.cookies.length,0);
  const otp=codeForStep(key,Math.floor(Date.now()/30000));
  const adminSession=session(await login(administrator.username,password,otp));
  assert.equal((await getSessions(adminSession)).statusCode,200);
  const replay=await login(administrator.username,password,otp);
  assert.equal(replay.statusCode,401);
  assert.equal(replay.cookies.length,0);
 }finally{
  await app.close();
  await sql`delete from audit_logs where user_id in (${owner.id},${stranger.id},${administrator.id})`;
  await sql`delete from users where id in (${owner.id},${stranger.id},${administrator.id})`;
  await sql.end();
 }
});
