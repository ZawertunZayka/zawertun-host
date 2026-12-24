/** Hosted disposable fixture only. Never expose a shell listener on a network. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,chmod,lstat,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket} from 'ws';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import Docker from 'dockerode';
import {terminalSession} from '../src/terminalSession.js';
import {projectTerminalOptions} from '../src/security.js';

import {managedTerminal} from '../src/managedTerminal.js';
import {runtimeActivityClient} from '../src/runtimeActivity.js';
import {dirname} from 'node:path';
import postgres from 'postgres';
import {managedPhpResolver} from '../src/projectProxy.js';
import {request} from 'node:http';
import {openRuntimeGateway} from '../src/runtimeGateway.js';
import {openManagedGateway} from '../src/managedGatewaySocket.js';
import {managedHttpReader} from '../src/managedHttp.js';

const env=process.env;
const managed=process.argv[2]==='--managed';
async function waitFor(path:string,seconds:number){
 for(let attempt=0;attempt<seconds*10;attempt++){
  const info=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(info){
   assert.ok(info.isFile()&&info.size===0&&info.nlink===1&&info.uid===process.getuid?.()&&(info.mode&0o777)===0o600);
   return;
  }
  await delay(100);
 }
 throw Error('Timed out waiting for disposable runtime');
}
assert.ok(env.CI==='true'&&env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'
 &&env.ZAWERTUN_DISPOSABLE_DOCKER_TESTS==='1','Disposable hosted runner required');
const id=env.ZAWERTUN_TEST_CONTAINER_ID;
assert.ok(id&&/^[a-f0-9]{64}$/.test(id));
const root=dirname(env.ZAWERTUN_TEST_PROJECTS_ROOT!);
assert.match(root,/^\/tmp\/zh-php-adoption-[a-zA-Z0-9]{8}$/);

const container=managed?null:new Docker({socketPath:'/var/run/docker.sock'}).getContainer(id);
if(container){
const inspect=await container.inspect();
assert.equal(inspect.Id,id);
assert.equal(inspect.Image,env.ZAWERTUN_TEST_IMAGE_ID);
assert.equal(inspect.Name,'/zh-p-'+env.ZAWERTUN_TEST_PROJECT);
assert.equal(inspect.Config.Labels['zawertun.project'],env.ZAWERTUN_TEST_PROJECT);
assert.equal(inspect.Config.Labels['zawertun.owner'],env.ZAWERTUN_TEST_OWNER);
assert.equal(inspect.Config.Labels['zawertun.disposable-test'],'php-adoption-v1');
assert.ok(inspect.HostConfig.ReadonlyRootfs&&!inspect.HostConfig.Privileged&&inspect.State.Running);
assert.equal(inspect.Config.User,'1000:1000');
}
const runtime=managed?runtimeActivityClient(root+'/control.sock'):null;
const host='ci-php-lab.example.test';
const httpRequest={method:'GET',path:'/',host,signal:new AbortController().signal};
const sql=managed?postgres({host:root+'/pgsocket',port:5432,username:'zh_route_reader',
 database:'zawertun_runtime_exercise_test',max:1,connect_timeout:3,idle_timeout:5}):null;
const resolve=sql&&managedPhpResolver(sql,'example.test');
let connections=0,admissions=0;
let cached:Awaited<ReturnType<ReturnType<typeof managedPhpResolver>>>=null;
let simulateStale=false;
let drainSession:string|undefined;
const read=runtime&&resolve&&managedHttpReader({
 acquire:async target=>{
  admissions++;
  const lease=await runtime(target);
  return {...lease,attachHttp:async(container,signal)=>{
   connections++;
   return lease.attachHttp(container,signal);
  }};
 },
 resolve:async name=>simulateStale?cached:resolve(name),
});
async function throughGateway(reader:ReturnType<typeof managedHttpReader>,name:string,status:number,visit=0,session='',target='/?session=1'){
 const gateway=await openManagedGateway(root,reader,true,true);
 try{
  const response=await new Promise<import('node:http').IncomingMessage>((accept,reject)=>{
   const multipart=visit===6;
   const upload='--ZSTI1234\r\nContent-Disposition: form-data; name="lesson"; filename="lesson.txt"\r\nContent-Type: text/plain\r\n\r\nZSTI test file\r\n--ZSTI1234--\r\n';
   const form=multipart?upload:visit===3?'lesson=Gliwice+ZSTI':visit===5?'logout=1':undefined;
   request({socketPath:gateway.socketPath,method:form?'POST':'GET',path:visit?target:httpRequest.path,
    headers:{Host:name,Cookie:'__Host-zh=ignored; PHPSESSID=ignored'+(session?'; '+session:''),Authorization:'ignored',
     ...(form?{Origin:'https://'+name,'Content-Length':form.length,'Content-Type':multipart?'multipart/form-data; boundary=ZSTI1234':'application/x-www-form-urlencoded'}:{})},
    agent:false,signal:AbortSignal.timeout(45000)},accept)
    .on('error',reject).end(form);
  });
  assert.equal(response.statusCode,status);
  assert.equal(response.headers['cache-control'],'private, no-store');
  if(status===503)assert.equal(response.headers['retry-after'],'5');
  let body='';
  for await(const chunk of response)body+=chunk.toString();
  assert.ok(response.complete);
  if(visit){
   if(visit===7){
    assert.equal(body,'completed during drain');
    return;
   }
   if(visit===6){
    assert.equal(body,'file verified');
    return;
   }
   if(visit===5){
    assert.equal(body,'signed out');
    assert.deepEqual(response.headers['set-cookie'],['__Host-zh-php=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax']);
    return;
   }
   assert.equal(body,'visits='+visit);
   if(visit===3){
    assert.equal(response.headers.location,'https://'+name+'/?session=1&saved=1');
    return response.headers.location;
   }
   const cookie=response.headers['set-cookie']?.[0];
   if(visit===1)assert.ok(cookie?.startsWith('__Host-zh-php=')&&cookie.endsWith('; Path=/; Secure; HttpOnly; SameSite=Lax'));
   return cookie?.split(';')[0];
  }
  if(status===200)assert.equal(body,'ZSTI Docker lab OK');
  else assert.doesNotMatch(body,/ZSTI Docker lab OK/);
 }finally{
  await gateway.close();
 }
}
if(read&&resolve&&sql){
 await waitFor(root+'/http-admitted',40);
 const gatewayDir=root+'/reader';
 const gateway=await openRuntimeGateway(sql,{runtimeDirectory:root,directory:gatewayDir,baseDomain:'example.test'});
 try{
  const checkPage=async(name:string,status:number)=>{
   const response=await new Promise<import('node:http').IncomingMessage>((accept,reject)=>{
    request({socketPath:gateway.socketPath,headers:{Host:name},path:'/',agent:false,
     signal:AbortSignal.timeout(45000)},accept).on('error',reject).end();
   });
   assert.equal(response.statusCode,status);
   assert.equal(response.headers['cache-control'],'private, no-store');
   let body='';
   for await(const chunk of response)body+=chunk.toString();
   assert.ok(response.complete);
   if(status===200)assert.equal(body,'ZSTI Docker lab OK');
   else assert.doesNotMatch(body,/ZSTI Docker lab OK/);
  };
  await checkPage('www.example.test',404);
  await checkPage(host,200);
  await writeFile(root+'/edge-ready','',{flag:'wx',mode:0o600});
  await waitFor(root+'/edge-finished',55);
  if(env.ZAWERTUN_TEST_IDLE_SECONDS){
   assert.match(env.ZAWERTUN_TEST_IDLE_SECONDS,/^(60|600)$/);
   await waitFor(root+'/idle-stopped',Number(env.ZAWERTUN_TEST_IDLE_SECONDS)+40);
   // Both requests must traverse the same still-open gateway, without retries.
   await Promise.all([checkPage(host,200),checkPage(host,200)]);
   await writeFile(root+'/idle-awake','',{flag:'wx',mode:0o600});
   await waitFor(root+'/idle-verified',15);
  }
 }finally{await gateway.close();}
 console.log('restricted_gateway_woke_php=true reserved_panel_refused=true');
 const [permissions]=await sql`select current_user as username,
  has_table_privilege(current_user,'projects','UPDATE') as can_update,
  has_table_privilege(current_user,'rust_project_intents','UPDATE') as can_change_intent`;
 assert.equal(permissions.username,'zh_route_reader');
 assert.equal(permissions.can_update,false);
 assert.equal(permissions.can_change_intent,false);
 cached=await resolve(host);
 assert.ok(cached&&cached.project===env.ZAWERTUN_TEST_PROJECT&&cached.owner===env.ZAWERTUN_TEST_OWNER&&cached.container===id);
 await assert.rejects(read({...httpRequest,host:'missing.example.test'},async()=>{}),/PHP_ROUTE_UNAVAILABLE/);
 assert.equal(admissions,0);
 await throughGateway(read,'missing.example.test',404);
 assert.equal(admissions,0);
 await throughGateway(read,host,200);
 assert.equal(connections,1);
 const session=await throughGateway(read,host,200,1);
 assert.ok(session);
 await throughGateway(read,host,200,2,session);
 const location=await throughGateway(read,host,303,3,session);
 assert.ok(location);
 const saved=new URL(location);
 await throughGateway(read,host,200,4,session,saved.pathname+saved.search);
 await throughGateway(read,host,200,6,session,'/?session=1&upload=1');
 console.log('gateway_multipart_verified=true');
 await throughGateway(read,host,200,5,session);
 // PHP strict mode must replace a replay of the destroyed session.
 const renewed=await throughGateway(read,host,200,1,session);
 assert.ok(renewed&&renewed!==session);
 drainSession=renewed;
 console.log('gateway_form_redirect=true gateway_php_logout=true');
 assert.equal(connections,8);
 assert.equal(admissions,8);
 console.log('gateway_php_session=true panel_cookie_filtered=true');
 await writeFile(root+'/http-finished','',{flag:'wx',mode:0o600});
 await waitFor(root+'/terminal-admitted',15);
}
const directory=await mkdtemp('/tmp/zh-terminal-');
const app=Fastify();
const key=randomUUID();
let client:WebSocket|undefined;
let exec:Docker.Exec|undefined;
let audits=0;
try{
 await chmod(directory,0o700);
 await app.register(websocket,{options:{maxPayload:16384}});
 app.get('/terminal',{websocket:true},(ws,req)=>{
  if(req.headers.authorization!==key){ws.close(1008);return;}
  void terminalSession(ws,{
   authorize:async()=>{assert.equal(req.headers.authorization,key);},
   prepare:async signal=>{
    if(runtime)return managedTerminal(runtime,{
     project:env.ZAWERTUN_TEST_PROJECT!,owner:env.ZAWERTUN_TEST_OWNER!,
    },signal,async()=>assert.equal(req.headers.authorization,key),async()=>{audits++;});
    assert.ok(container);
    const shell=await container.exec({...projectTerminalOptions('ci-php-lab'),abortSignal:signal});
    exec=shell;
    return {
     start:()=>shell.start({hijack:true,stdin:true,Tty:true}),
     resize:size=>shell.resize(size),
     audit:async()=>{audits++;},
    };
   },
  }).then(()=>{if(ws.readyState===1)ws.send('ready-for-probe');});
 });
 const path=directory+'/term.sock';
 await app.listen({path});
 function connect(){return new WebSocket('ws+unix://'+path+':/terminal',{headers:{authorization:key}});}
 const socket=connect();
 client=socket;
 let output='';
 const closed=once(socket,'close');
 socket.on('message',chunk=>{output+=chunk.toString();});
 async function expectOutput(text:string,read=()=>output){
  for(let i=0;i<100;i++){
   if(read().includes(text))return;
   await delay(50);
  }
  throw Error('Terminal did not answer the disposable probe');
 }
 await expectOutput('ready-for-probe');
 socket.send(JSON.stringify({input:"printf 'CHECK=%s:%s\\n' \"$(id -u)\" \"$PWD\"\n"}));
 await expectOutput('CHECK=1000:/var/www/html');
 if(runtime){
  const interrupted=connect();
  let extra='';
  interrupted.on('message',chunk=>{extra+=chunk.toString();});
  const dropped=once(interrupted,'close');
  await expectOutput('ready-for-probe',()=>extra);
  interrupted.send(JSON.stringify({input:"printf 'SECOND=%s\\n' \"$(id -u)\"\n"}));
  await expectOutput('SECOND=1000',()=>extra);
  assert.ok(read&&drainSession);
  // Observe the actual PHP worker through its existing unprivileged shell.
  // Never rely on a fixed sleep to decide whether the request is in flight.
  let settled=false;
  const draining=throughGateway(read,host,200,7,drainSession,'/?session=1&drain=1')
   .finally(()=>{settled=true;});
  const premature=draining.then(()=>{throw Error('PHP response finished before release');});
  socket.send(JSON.stringify({input:"while [ ! -f /tmp/zh-http-active ]; do sleep 0.1; done; printf 'HTTP=%s\\n' active\n"}));
  await Promise.race([expectOutput('HTTP=active'),premature]);
  assert.equal(connections,9);
  await writeFile(root+'/terminal-active','',{flag:'wx',mode:0o600});
  await Promise.race([waitFor(root+'/http-release',22),premature]);
  assert.equal(settled,false);
  socket.send(JSON.stringify({input:'touch /tmp/zh-http-release\n'}));
  await draining;
  await writeFile(root+'/http-drained','',{flag:'wx',mode:0o600});
  console.log('live_php_survived_manual_stop=true');
  await waitFor(root+'/terminal-draining',35);
  await assert.rejects(read(httpRequest,async()=>{}),/PHP_ROUTE_UNAVAILABLE/);
  assert.equal(admissions,9);
  await throughGateway(read,host,404);
  assert.equal(admissions,9);
  // A stale gateway must still be refused by the manager itself.
  simulateStale=true;
  await assert.rejects(read(httpRequest,async()=>{}),/RUNTIME_ACTIVITY_UNAVAILABLE/);
  assert.equal(connections,9);
  assert.equal(admissions,10);
  await throughGateway(read,host,503);
  assert.equal(connections,9);
  assert.equal(admissions,11);
  console.log('gateway_stop_404=true gateway_stale_503=true');
  console.log('http_woke_php=true stale_http_after_stop_denied=true sql_http_after_stop_denied=true');
  socket.send(JSON.stringify({input:"printf 'DRAIN=%s\\n' \"$(id -u)\"\n"}));
  await expectOutput('DRAIN=1000');
  // Keep the second exec alive briefly after its client disappears.
  interrupted.send(JSON.stringify({input:"trap '' HUP; printf 'BUSY=%s\\n' \"$(id -u)\"; exec sleep 5\n"}));
  await expectOutput('BUSY=1000',()=>extra);
  interrupted.terminate();
  await dropped;
 }
 socket.send(JSON.stringify({input:'exit 0\n'}));
 const [code]=await closed;
 assert.equal(code,1000);
 assert.equal(audits,runtime?2:1);
 assert.ok(output.includes('CHECK=1000:/var/www/html'),'Missing unprivileged shell proof');
 if(runtime){
  assert.equal(exec,undefined);
  console.log('terminal_runtime_lease=true manual_drain_preserved_shell=true backend_exec=false');
 }else{
 assert.ok(exec);
 for(let i=0;i<30;i++){
  const result:Docker.ExecInspectInfo=await exec.inspect();
  assert.equal(result.ID,exec.id);
  assert.equal(result.ContainerID,id);
  if(!result.Running&&result.ExitCode===0){
   console.log('terminal_websocket=true terminal_uid_verified=true terminal_exit_observed=true');
   break;
  }
  assert.ok(i<29,'Unconfirmed terminal exit');
  await delay(100);
 }
 }
}finally{
 client?.terminate();
 await sql?.end({timeout:1});
 await app.close();
 await rm(directory,{force:true,recursive:true});
}
