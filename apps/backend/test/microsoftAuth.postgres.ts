import {randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import argon2 from 'argon2';
import {auth,hashToken} from '../src/auth.js';
import {microsoftConfig} from '../src/config.js';
import {encrypt,migrate,sql} from '../src/db.js';
import {CURRENT_TERMS_VERSION} from '../src/terms.js';
import {codeForStep} from '../src/totp.js';

test('Entra callback links accounts transactionally and isolates emergency login',async()=>{
 assert.equal(process.env.ZAWERTUN_DISPOSABLE_TEST_DB,'true');
 assert.ok(microsoftConfig);
 const settings=microsoftConfig;
 const app=Fastify();
 const password='local-hosting-test-password';
 const passHash=await argon2.hash(password);
 const primary=await seedAccount('user');
 const secondary=await seedAccount('user');
 const administrator=await seedAccount('admin');
 const schoolAdministrator=await seedAccount('admin');
 const projectId=randomUUID();
 const codeForNew=randomUUID(),codeForLink=randomUUID(),codeForAdmin=randomUUID();
 const adminKey=randomBytes(20);
 const validCallback='/api/auth/microsoft/callback';
 const headers={origin:settings.callback.origin};
 let requests=0;
 const identities=new Set([codeForNew,codeForLink,codeForAdmin]);
 const cookies=(response:{cookies:Array<{name:string;value:string}>},name:string)=>{
  const found=response.cookies.find(item=>item.name===name);
  assert.ok(found);
  return found.value;
 };
 async function seedAccount(role:string){
  const id=randomUUID(),username='user_'+id.slice(0,8),email=username+'@example.test';
  return {id,username,email,role};
 }
 function decodeBase32(value:string){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,buffer=0;const bytes:number[]=[];
  for(const char of value){buffer=(buffer<<5)|alphabet.indexOf(char);bits+=5;if(bits>=8){bytes.push((buffer>>>(bits-8))&255);bits-=8;}}
  return Buffer.from(bytes);
 }
 const me=(token:string)=>app.inject({method:'GET',url:'/api/me',cookies:{'__Host-zh':token}});
 const post=(path:string,payload:object)=>app.inject({method:'POST',url:'/api/auth/'+path,payload,headers});
 async function start(linkTo?:{identifier:string;password:string}){
  const response=await post('microsoft/start',linkTo?{linkTo}:{});
  assert.equal(response.statusCode,200);
  const state=new URL(response.json().url).searchParams.get('state');
  assert.match(state??'',/^[A-Za-z0-9_-]{43}$/);
  return {state,browser:cookies(response,'__Host-zh-oidc')};
 }
 const callback=(attempt:{state:string|null;browser:string},code:string,browser=attempt.browser)=>
  app.inject({method:'GET',url:`${validCallback}?code=${code}&state=${attempt.state}`,cookies:{'__Host-zh-oidc':browser}});
 function result(response:{headers:{location?:string|string[]}},kind:string){
  assert.equal(new URL(String(response.headers.location)).searchParams.get('school'),kind);
 }
 try{
  await migrate();
  for(const entry of [primary,secondary,administrator,schoolAdministrator]){
   await sql`insert into users(id,username,email,password_hash,email_verified,role,terms_version)
    values(${entry.id},${entry.username},${entry.email},${passHash},true,${entry.role},${CURRENT_TERMS_VERSION})`;
  }
  await sql`insert into projects(id,user_id,name,slug,runtime) values
   (${projectId},${primary.id},'Existing site',${'site-'+projectId.slice(0,8)},'static')`;
  await sql`insert into admin_totp(user_id,encrypted_key) values(${administrator.id},${encrypt(adminKey.toString('hex'))})`;
  await sql`insert into microsoft_identities(tenant_id,object_id,user_id) values(${settings.tenantId},${codeForAdmin},${schoolAdministrator.id})`;
  await app.register(cookie);
  await auth(app,{
   async authorize(flow){return new URL('https://login.microsoftonline.com/?'+new URLSearchParams({state:flow.state}));},
   async identify(url,flow){
    requests++;
    assert.match(flow.verifier,/^[A-Za-z0-9_-]{43}$/);
    assert.match(flow.nonce,/^[A-Za-z0-9_-]{43}$/);
    assert.equal(url.searchParams.get('state'),flow.state);
    const code=url.searchParams.get('code');
    if(!code||!identities.has(code))throw new Error('Rejected');
    return {tenantId:settings.tenantId,objectId:code,preferredUsername:`student${code.replaceAll('-','').slice(0,8)}@zstigliwicepl.onmicrosoft.com`};
   },
  });
  assert.equal((await post('register',{})).statusCode,403);
  assert.equal((await post('login',{identifier:primary.username,password})).statusCode,403);
  assert.equal((await post('password/request',{email:primary.email})).statusCode,403);
  const oldUserToken=randomBytes(32).toString('hex');
  await sql`insert into sessions(id,user_id,expires_at) values(${hashToken(oldUserToken)},${primary.id},now()+interval '1 hour')`;
  assert.equal((await me(oldUserToken)).statusCode,401);

  const first=await start();
  result(await callback(first,codeForNew,randomBytes(32).toString('base64url')),'invalid');
  assert.equal(requests,0);
  const accepted=await callback(first,codeForNew);
  result(accepted,'ok');
  assert.equal(accepted.statusCode,303);
  const firstUser=(await me(cookies(accepted,'__Host-zh'))).json();
  assert.match(firstUser.username,/^S\.Tudent[a-f0-9]{8}$/,'new school account names come from the verified email local part');
  assert.equal(firstUser.email,null);
  assert.equal(firstUser.terms_version,null);
  assert.equal(requests,1);
  result(await callback(first,codeForNew),'invalid');
  assert.equal(requests,1);
  const repeated=await callback(await start(),codeForNew);
  assert.equal((await me(cookies(repeated,'__Host-zh'))).json().id,firstUser.id);

  assert.equal((await post('microsoft/start',{linkTo:{identifier:primary.username,password:'invalid-test-password'}})).statusCode,401);
  const linked=await callback(await start({identifier:primary.username,password}),codeForLink);
  result(linked,'ok');
  assert.equal((await me(cookies(linked,'__Host-zh'))).json().id,primary.id);
  const [project]=await sql`select user_id from projects where id=${projectId}`;
  assert.equal(project.user_id,primary.id);
  assert.equal((await sql`select id from sessions where id=${hashToken(oldUserToken)}`).length,0);
  result(await callback(await start({identifier:secondary.username,password}),codeForLink),'conflict');

  assert.equal((await post('emergency',{identifier:primary.username,password})).statusCode,401);
  assert.equal((await post('emergency',{identifier:administrator.username,password})).statusCode,403);
  const otp=codeForStep(adminKey,Math.floor(Date.now()/30000));
  const emergency=await post('emergency',{identifier:administrator.username,password,otp});
  assert.equal(emergency.statusCode,200);
  assert.equal((await me(cookies(emergency,'__Host-zh'))).json().role,'admin');

  const schoolAdmin=await callback(await start(),codeForAdmin);
  result(schoolAdmin,'admin-otp');
  const pendingToken=cookies(schoolAdmin,'__Host-zh');
  assert.equal((await me(pendingToken)).statusCode,401,'the Microsoft callback alone does not grant administrator access');
  const setup=await app.inject({method:'POST',url:'/api/auth/microsoft/admin-totp/setup',cookies:{'__Host-zh':pendingToken},headers});
  assert.equal(setup.statusCode,200);
  assert.equal(setup.json().configured,false,'new school administrators receive an MFA enrollment key');
  assert.match(setup.json().secret,/^[A-Z2-7]{32}$/);
  const schoolKey=decodeBase32(setup.json().secret);
  const schoolOtp=codeForStep(schoolKey,Math.floor(Date.now()/30000)+1);
  const verified=await app.inject({method:'POST',url:'/api/auth/microsoft/admin-totp/verify',cookies:{'__Host-zh':pendingToken},headers,payload:{otp:schoolOtp}});
  assert.equal(verified.statusCode,200);
  assert.equal((await me(pendingToken)).json().id,schoolAdministrator.id,'administrator access requires Microsoft identity and TOTP');
  assert.equal((await me(pendingToken)).json().role,'admin');
 }finally{
  await app.close();
  await sql.end();
 }
});
