/** Hosted disposable fixture only. Never expose a shell listener on a network. */
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,chmod} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {WebSocket} from 'ws';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import Docker from 'dockerode';
import {terminalSession} from '../src/terminalSession.js';
import {projectTerminalOptions} from '../src/security.js';

const env=process.env;
assert.ok(env.CI==='true'&&env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'
 &&env.ZAWERTUN_DISPOSABLE_DOCKER_TESTS==='1','Disposable hosted runner required');
const id=env.ZAWERTUN_TEST_CONTAINER_ID;
assert.ok(id&&/^[a-f0-9]{64}$/.test(id));
const container=new Docker({socketPath:'/var/run/docker.sock'}).getContainer(id);
const inspect=await container.inspect();
assert.equal(inspect.Id,id);
assert.equal(inspect.Image,env.ZAWERTUN_TEST_IMAGE_ID);
assert.equal(inspect.Name,'/zh-p-'+env.ZAWERTUN_TEST_PROJECT);
assert.equal(inspect.Config.Labels['zawertun.project'],env.ZAWERTUN_TEST_PROJECT);
assert.equal(inspect.Config.Labels['zawertun.owner'],env.ZAWERTUN_TEST_OWNER);
assert.equal(inspect.Config.Labels['zawertun.disposable-test'],'php-adoption-v1');
assert.ok(inspect.HostConfig.ReadonlyRootfs&&!inspect.HostConfig.Privileged&&inspect.State.Running);
assert.equal(inspect.Config.User,'1000:1000');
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
 const socket=new WebSocket('ws+unix://'+path+':/terminal',{headers:{authorization:key}});
 client=socket;
 let output='',sent=false;
 socket.on('message',chunk=>{
  output+=chunk.toString();
  if(!sent&&output.includes('ready-for-probe')){
   sent=true;
   socket.send(JSON.stringify({input:"printf 'CHECK=%s:%s\\n' \"$(id -u)\" \"$PWD\"; exit 0\n" }));
  }
 });
 const [code]=await once(socket,'close');
 assert.equal(code,1000);
 assert.equal(audits,1);
 assert.ok(output.includes('CHECK=1000:/var/www/html'),'Missing unprivileged shell proof');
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
}finally{
 client?.terminate();
 await app.close();
 await rm(directory,{force:true,recursive:true});
}
