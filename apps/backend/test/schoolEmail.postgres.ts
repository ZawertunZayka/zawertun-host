import {randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import argon2 from 'argon2';
import {auth,hashToken} from '../src/auth.js';
import {migrate,sql} from '../src/db.js';
import {CURRENT_TERMS_VERSION} from '../src/terms.js';
import {config} from '../src/config.js';

test('school email mode requires fresh verification and preserves legacy ownership',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 assert.equal(process.env.AUTH_MODE,'school_email');
 const app=Fastify();
 const password='local-hosting-test-password';
 const suffix=randomBytes(4).toString('hex');
 const oldId=randomUUID(),outsiderId=randomUUID();
 const email='school_'+suffix+'@zstigliwicepl.onmicrosoft.com';
 const username='school_'+suffix;
 const delivered=new Map<string,string>();
 const headers={origin:'https://localhost:8443'};
 const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/auth/'+path,payload,headers});
 const login=()=>post('login',{identifier:username,password});
 try{
  await migrate();
  await app.register(cookie);
  await auth(app,undefined,async(to,_username,token)=>{delivered.set(to,token);});
  const digest=await argon2.hash(password);
  await sql`insert into users(id,username,email,password_hash,email_verified,terms_version)
   values(${oldId},${username},${email},${digest},true,${CURRENT_TERMS_VERSION}),
    (${outsiderId},${'old_'+suffix},${suffix+'@example.test'},${digest},true,${CURRENT_TERMS_VERSION})`;
  assert.equal((await login()).statusCode,403);
  const oldToken=randomBytes(32).toString('hex');
  await sql`insert into sessions(id,user_id,expires_at) values(${hashToken(oldToken)},${oldId},now()+interval '1 hour')`;
  assert.equal((await app.inject({url:'/api/me',cookies:{'__Host-zh':oldToken}})).statusCode,401);
  assert.equal((await post('resend-verification',{identifier:username,password})).statusCode,200);
  const token=delivered.get(email);
  assert.ok(token);
  const verification=await post('verify-email',{token});
  assert.equal(verification.statusCode,200);
  assert.equal((await post('verify-email',{token})).statusCode,400);
  const success=await login();
  assert.equal(success.statusCode,200);
  const cookieValue=success.cookies.find(item=>item.name==='__Host-zh')!.value;
  assert.equal((await app.inject({url:'/api/me',cookies:{'__Host-zh':cookieValue}})).json().id,oldId);
  assert.equal((await post('login',{identifier:'old_'+suffix,password})).statusCode,403);
  const invalidDomains=['a@example.test','a@zstigliwicepl.onmicrosoft.com.evil.test','a@evilzstigliwicepl.onmicrosoft.com'];
  for(const external of invalidDomains){
   const response=await post('register',{username:'new_'+suffix,email:external,password,termsAccepted:true,termsVersion:CURRENT_TERMS_VERSION});
   assert.equal(response.statusCode,400);
  }
  const createdEmail='new_'+email;
  const registration=await post('register',{username:'new_'+suffix,email:createdEmail,password,termsAccepted:true,termsVersion:CURRENT_TERMS_VERSION});
  assert.equal(registration.statusCode,201);
  assert.equal(registration.json().verificationRequired,true);
  assert.equal((await post('login',{identifier:'new_'+suffix,password})).statusCode,403);
  assert.equal((await post('verify-email',{token:delivered.get(createdEmail)})).statusCode,200);
  assert.equal((await post('login',{identifier:'new_'+suffix,password})).statusCode,200);
  // Keep the shared Microsoft/email capacity lock held while two registration
  // requests finish hashing. Both must wait on PostgreSQL, proving the guard
  // is cross-process rather than the old in-memory exclusive queue.
  const savedMaxUsers=config.MAX_USERS;
  const [{count:before}]=await sql`select count(*)::int as count from users`;
  config.MAX_USERS=before+1;
  let first:Promise<any>|undefined,second:Promise<any>|undefined;
  try{
   await sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(1539869213)`;
    const body=(tag:string)=>({username:tag+'_'+suffix,email:tag+'_'+email,password,termsAccepted:true,termsVersion:CURRENT_TERMS_VERSION});
    first=Promise.resolve(post('register',body('racea')));
    second=Promise.resolve(post('register',body('raceb')));
    const deadline=Date.now()+5000;
    let waiting=0;
    while(Date.now()<deadline){
     const [row]=await sql`select count(*)::int as count from pg_locks where locktype='advisory' and classid=0::oid and objid=1539869213::oid and not granted and database=(select oid from pg_database where datname=current_database())`;
     waiting=row.count;
     if(waiting>=2)break;
     await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.equal(waiting,2,'both requests must wait on the same PostgreSQL account-capacity lock');
   });
   const results=await Promise.all([first!,second!]);
   assert.deepEqual(results.map(r=>r.statusCode).sort(),[201,409]);
   const [{count:after}]=await sql`select count(*)::int as count from users`;
   assert.equal(after,before+1,'parallel registrations must not exceed the final free account slot');
  }finally{
   await Promise.allSettled([first,second].filter((p):p is Promise<any>=>!!p));
   config.MAX_USERS=savedMaxUsers;
  }
 }finally{
  await app.close();
  await sql.end();
 }
});
