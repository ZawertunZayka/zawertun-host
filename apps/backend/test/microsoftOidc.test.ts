import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomBytes,sign,type KeyObject} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import * as oidc from 'openid-client';
import {exchangeMicrosoftCode,microsoftIssuer,microsoftOidc,type OidcFlow} from '../src/microsoftOidc.js';
import {isSchoolEmail,microsoftCallbackPath,readMicrosoftConfig,schoolDomain,schoolUsernameFromEmail} from '../src/schoolAuthConfig.js';

const tenantId='11aaaa11-aaaa-4111-8111-111111111111';
const clientId='22bbbb22-bbbb-4222-8222-222222222222';
const objectId='33cccc33-cccc-4333-8333-333333333333';
const groupId='44dddd44-dddd-4444-8444-444444444444';
const otherId='55eeee55-eeee-4555-8555-555555555555';
const panelOrigin='https://panel.example.test';
const issuer=microsoftIssuer(tenantId);
const authority=new URL(issuer);
const tenantUrl=new URL(`/${tenantId}/oauth2/v2.0/`,authority);
const metadata={
 issuer,
 authorization_endpoint:new URL('authorize',tenantUrl).href,
 token_endpoint:new URL('token',tenantUrl).href,
 jwks_uri:new URL(`/${tenantId}/discovery/v2.0/keys`,authority).href,
 id_token_signing_alg_values_supported:['RS256'],
};
const callbackUrl=new URL(microsoftCallbackPath,panelOrigin);
const secret=randomBytes(32).toString('base64url');
const settings={tenantId,clientId,groupId,callback:callbackUrl,secret};
const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const {privateKey:otherKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'school-signing-key',alg:'RS256',use:'sig'};
const generateFlow=():OidcFlow=>({
 state:oidc.randomState(),nonce:oidc.randomNonce(),verifier:oidc.randomPKCECodeVerifier(),
});

function token(claims:Record<string,unknown>,key:KeyObject):string{
 const encode=(value:object)=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const payload=encode(claims);
 const header=encode({alg:'RS256',kid:jwk.kid,typ:'JWT'});
 return `${header}.${payload}.${sign('sha256',Buffer.from(`${header}.${payload}`),key).toString('base64url')}`;
}

function signedResponse(overrides:Record<string,unknown>={},options:{key?:KeyObject;state?:string}={}){
 const flow=generateFlow();
 const now=Math.floor(Date.now()/1000);
 const idToken=token({
  iss:issuer,aud:clientId,sub:'pairwise-student-subject',iat:now,exp:now+600,
  nonce:flow.nonce,tid:tenantId,oid:objectId,ver:'2.0',acct:0,
  preferred_username:`uczen@${schoolDomain}`,groups:[groupId],...overrides,
 },options.key??privateKey);
 const callback=new URL(callbackUrl);
 callback.search=new URLSearchParams({code:'school-authorization-code',state:options.state??flow.state}).toString();
 const client=new oidc.Configuration(metadata,clientId,{id_token_signed_response_alg:'RS256'},oidc.ClientSecretPost(secret));
 oidc.enableNonRepudiationChecks(client);
 const requests:{method:string;url:string;form?:URLSearchParams}[]=[];
 client[oidc.customFetch]=async(url,request)=>{
  assert.ok(url===metadata.token_endpoint||url===metadata.jwks_uri,'Only token and JWKS endpoints are used');
  requests.push({
   method:request.method,url,
   form:request.body instanceof URLSearchParams?request.body:undefined,
  });
  if(url===metadata.jwks_uri)return Response.json({keys:[jwk]});
  return Response.json({token_type:'Bearer',access_token:'unused-fixture-token',id_token:idToken});
 };
 return {flow,requests,exchange:()=>exchangeMicrosoftCode(client,callback,flow,settings)};
}

test('creates a tenant-specific authorization URL using only OIDC scopes and an S256 challenge',async(t)=>{
 t.mock.method(globalThis,'fetch',async(url:string|URL)=>{
  assert.equal(String(url),`${issuer}/.well-known/openid-configuration`);
  return Response.json(metadata);
 });
 const flow=generateFlow();
 const url=await microsoftOidc(settings).authorize(flow);
 assert.equal(url.origin+url.pathname,metadata.authorization_endpoint);
 assert.deepEqual(Object.fromEntries(url.searchParams),{
  redirect_uri:callbackUrl.href,response_type:'code',response_mode:'query',scope:'openid profile',
  code_challenge_method:'S256',code_challenge:createHash('sha256').update(flow.verifier).digest('base64url'),
  state:flow.state,nonce:flow.nonce,prompt:'select_account',client_id:clientId,
 });
});

test('exchanges the code using the original PKCE verifier and verifies the ID token against provider JWKS',async()=>{
 const fixture=signedResponse();
 assert.deepEqual(await fixture.exchange(),{tenantId,objectId,preferredUsername:`uczen@${schoolDomain}`});
 assert.deepEqual(fixture.requests.map(({method,url})=>[method,url]),[
  ['POST',metadata.token_endpoint],['GET',metadata.jwks_uri],
 ]);
 assert.deepEqual(Object.fromEntries(fixture.requests[0].form!),{
  grant_type:'authorization_code',code:'school-authorization-code',redirect_uri:callbackUrl.href,
  code_verifier:fixture.flow.verifier,client_id:clientId,client_secret:secret,
 });
});

test('rejects a mismatched state before contacting the token endpoint',async()=>{
 const fixture=signedResponse({},{state:oidc.randomState()});
 await assert.rejects(fixture.exchange());
 assert.equal(fixture.requests.length,0);
});

test('rejects an ID token signed with a different key from the key advertised in JWKS',async()=>{
 const fixture=signedResponse({},{key:otherKey});
 await assert.rejects(fixture.exchange());
 assert.ok(fixture.requests.some(({url})=>url===metadata.jwks_uri),'Rejection includes a signature check');
});

for(const [name,claims] of [
 ['issuer',{iss:microsoftIssuer(otherId)}],
 ['audience',{aud:otherId}],
 ['expiration',{exp:Math.floor(Date.now()/1000)-3600}],
 ['nonce',{nonce:'different-nonce'}],
] as const){
 test(`rejects a signed ID token with invalid ${name}`,async()=>{
  const fixture=signedResponse(claims);
  await assert.rejects(fixture.exchange());
  assert.equal(fixture.requests[0]?.url,metadata.token_endpoint);
 });
}

for(const [name,claims,error] of [
 ['tenant claim',{tid:otherId},/School tenant required/],
 ['guest membership',{acct:1},/School membership required/],
 ['missing membership claim',{acct:undefined},/School membership required/],
 ['external identity provider',{idp:microsoftIssuer(otherId)},/External identities/],
 ['non-school UPN',{preferred_username:'uczen@example.test'},/School membership required/],
 ['missing student group',{groups:[otherId]},/Student group membership required/],
 ['group overage without a direct group claim',{groups:undefined,_claim_names:{groups:'src1'}},/Student group membership required/],
] as const){
 test(`rejects a signed ID token with ${name}`,async()=>{
  const fixture=signedResponse(claims);
  await assert.rejects(fixture.exchange(),error);
  assert.ok(fixture.requests.some(({url})=>url===metadata.jwks_uri));
 });
}

test('accepts the tenant-specific v1 identity provider identifier with a v2 token',async()=>{
 const fixture=signedResponse({acct:'0',idp:`https://sts.windows.net/${tenantId}/`});
 assert.deepEqual(await fixture.exchange(),{tenantId,objectId,preferredUsername:`uczen@${schoolDomain}`});
});

const testEnvironment={
 MICROSOFT_CLIENT_ID:clientId,
 MICROSOFT_TENANT_ID:tenantId,
 MICROSOFT_REDIRECT_URI:callbackUrl.href,
};
test('limits Microsoft redirect URI to the HTTPS panel callback and fixes the allowed domain',()=>{
 assert.equal(readMicrosoftConfig({...testEnvironment,MICROSOFT_CLIENT_SECRET:secret},panelOrigin).callback.href,callbackUrl.href);
 for(const redirect of [
  callbackUrl.href+'?redirect=elsewhere',
  callbackUrl.href+'#token',
  new URL('/other-path',panelOrigin).href,
  new URL(microsoftCallbackPath,'http://panel.example.test').href,
  new URL(microsoftCallbackPath,'https://other.example.test').href,
  'https://name@panel.example.test'+microsoftCallbackPath,
 ]){
  assert.throws(()=>readMicrosoftConfig({...testEnvironment,MICROSOFT_CLIENT_SECRET:secret,MICROSOFT_REDIRECT_URI:redirect},panelOrigin),/HTTPS callback/);
 }
 assert.throws(()=>readMicrosoftConfig({
  ...testEnvironment,MICROSOFT_CLIENT_SECRET:secret,MICROSOFT_ALLOWED_DOMAIN:'example.test',
 },panelOrigin));
});

test('supports an application secret file and rejects absent, ambiguous or malformed credentials',t=>{
 const directory=mkdtempSync(join(tmpdir(),'zawertun-oidc-test-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const file=join(directory,'mock-secret');
 writeFileSync(file,secret+'\n',{mode:0o600});
 const environment={...testEnvironment,MICROSOFT_CLIENT_SECRET_FILE:file};
 assert.equal(readMicrosoftConfig(environment,panelOrigin).secret,secret);
 assert.throws(()=>readMicrosoftConfig(testEnvironment,panelOrigin),/one Microsoft application secret source/);
 assert.throws(()=>readMicrosoftConfig({...environment,MICROSOFT_CLIENT_SECRET:secret},panelOrigin),/one Microsoft application secret source/);
 assert.throws(()=>readMicrosoftConfig({...testEnvironment,MICROSOFT_CLIENT_SECRET:'short'},panelOrigin),/Invalid Microsoft application secret/);
});

test('school email validation accepts exactly the institutional domain',()=>{
 assert.equal(isSchoolEmail(`student@${schoolDomain.toUpperCase()}`),true);
 assert.equal(isSchoolEmail(`student@fake.${schoolDomain}`),false);
 assert.equal(isSchoolEmail(`student@${schoolDomain}.example.test`),false);
 assert.equal(isSchoolEmail(`student@other${schoolDomain}`),false);
 assert.equal(isSchoolEmail(`student@${schoolDomain} `),false);
});

test('school username is derived from the verified institutional email local part',()=>{
 assert.equal(schoolUsernameFromEmail(`oklufinskyi@${schoolDomain}`),'O.Klufinskyi');
 assert.equal(schoolUsernameFromEmail(`ab@${schoolDomain}`),null);
 assert.equal(schoolUsernameFromEmail('not-an-email'),null);
});
