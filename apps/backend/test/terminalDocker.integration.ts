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
if(managed)await waitFor(root+'/terminal-admitted',115);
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
  await writeFile(root+'/terminal-active','',{flag:'wx',mode:0o600});
  await waitFor(root+'/terminal-draining',35);
  socket.send(JSON.stringify({input:"printf 'DRAIN=%s\\n' \"$(id -u)\"\n"}));
  await expectOutput('DRAIN=1000');
  // Keep the second exec alive briefly after its client disappears.
  interrupted.send(JSON.stringify({input:"trap '' HUP; printf 'BUSY=%s\\n' \"$(id -u)\"; exec sleep 2\n"}));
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
 await app.close();
 await rm(directory,{force:true,recursive:true});
}
