import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import net from 'node:net';
import {PassThrough} from 'node:stream';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {RuntimeBroker} from '../server.mjs';

const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function pending(promise){let settled=false;promise.then(()=>{settled=true;},()=>{settled=true;});await turn();await turn();assert.equal(settled,false,'drain must still be waiting');}
async function close(server){server.closeAllConnections();if(server.listening)await new Promise(resolve=>server.close(resolve));}
async function fixture(t,daemonHandler=(_req,res)=>res.end('{}')){
 const directory=await mkdtemp(path.join(tmpdir(),'zh-runtime-drain-'));
 const daemonPath=path.join(directory,'daemon.sock'),brokerPath=path.join(directory,'broker.sock');
 const sockets=new Set();
 const daemon=http.createServer(daemonHandler);
 const broker=new RuntimeBroker({socketPath:daemonPath});
 const server=broker.server();
 for(const source of [daemon,server])source.on('connection',socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
 await new Promise(resolve=>daemon.listen(daemonPath,resolve));
 await new Promise(resolve=>server.listen(brokerPath,resolve));
 t.after(async()=>{for(const socket of sockets)socket.destroy();await close(server);await close(daemon);await rm(directory,{recursive:true});});
 return {broker,server,daemon,brokerPath};
}
function request(socketPath,path='/'){
 const client=http.get({socketPath,path,agent:false});client.on('error',()=>{});return client;
}
async function connect(socketPath){const socket=net.createConnection(socketPath);socket.on('error',()=>{});await new Promise(resolve=>socket.once('connect',resolve));return socket;}

test('shutdown waits for accepted mutation after its client disconnects and is idempotent',{timeout:5000},async t=>{
 const accepted=deferred(),release=deferred(),finished=deferred();
 const {broker,server,brokerPath}=await fixture(t,async(req,res)=>{req.resume();accepted.resolve();await release.promise;res.end('{}');});
 broker.handle=async(_req,res)=>{await broker.daemonJson('POST','/accepted-mutation',{});finished.resolve();if(!res.destroyed)res.end('done');};
 const client=request(brokerPath);await accepted.promise;client.destroy();
 const draining=broker.shutdown(server);assert.equal(broker.draining,true);assert.equal(broker.shutdown(server),draining);
 await pending(draining);release.resolve();await finished.promise;await draining;
 assert.equal(broker.drainUncertain,false);
});

test('daemon response headers do not complete drain before the body ends',{timeout:5000},async t=>{
 const headers=deferred(),release=deferred();
 const {broker,server}=await fixture(t,async(req,res)=>{req.resume();res.writeHead(200,{'content-type':'application/json'});res.write('{');headers.resolve();await release.promise;res.end('}');});
 const response=await broker.daemon('POST','/streaming-mutation',{});response.resume();await headers.promise;
 const draining=broker.shutdown(server);await pending(draining);release.resolve();await draining;assert.equal(response.complete,true);
});

test('premature mutation response close makes drain uncertainty sticky',{timeout:5000},async t=>{
 const body=deferred(),release=deferred();
 const {broker}=await fixture(t,async(req,res)=>{req.resume();if(req.method==='GET'){res.end('{}');return;}res.writeHead(200,{'content-length':'100'});res.write('{');body.resolve();await release.promise;res.destroy();});
 const response=await broker.daemon('POST','/uncertain-mutation',{});response.on('error',()=>{});response.resume();await body.promise;
 const closed=new Promise(resolve=>response.once('close',resolve));release.resolve();await closed;
 assert.equal(broker.drainUncertain,true);
 await broker.daemonJson('GET','/later-read');
 assert.equal(broker.drainUncertain,true,'later traffic cannot clear uncertain mutation outcome');
});

test('draining rejects a pipelined request on an already accepted connection',{timeout:5000},async t=>{
 const accepted=deferred(),release=deferred();
 const {broker,server,brokerPath}=await fixture(t);
 const paths=[];
 broker.handle=async(req,res)=>{paths.push(req.url);accepted.resolve();await release.promise;res.end('accepted');};
 const socket=await connect(brokerPath);let output='';socket.on('data',bytes=>{output+=bytes.toString();});
 const closed=new Promise(resolve=>socket.once('close',resolve));
 socket.write('GET /accepted HTTP/1.1\r\nHost: runtime\r\n\r\n');await accepted.promise;
 const draining=broker.shutdown(server);socket.write('GET /late HTTP/1.1\r\nHost: runtime\r\nConnection: close\r\n\r\n');
 await turn();await turn();release.resolve();await closed;await draining;
 assert.deepEqual(paths,['/accepted']);assert.match(output,/HTTP\/1\.1 200/);assert.match(output,/HTTP\/1\.1 503/);
});

test('HTTP listener closure does not complete drain while an upgraded stream is open',{timeout:5000},async t=>{
 const accepted=deferred();
 const {broker,server,brokerPath}=await fixture(t);
 broker.upgrade=async(_req,socket)=>{socket.resume();socket.on('end',()=>socket.destroy());socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');accepted.resolve();};
 const socket=await connect(brokerPath);socket.resume();
 socket.write('POST /terminal HTTP/1.1\r\nHost: runtime\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');await accepted.promise;
 const draining=broker.shutdown(server);await pending(draining);socket.destroy();await draining;
});

test('closed terminal transport is insufficient until Docker independently confirms exec stopped',{timeout:5000},async t=>{
 const observed=deferred();let running=true,inspections=0;
 const execId='b'.repeat(64);
 const {broker,server}=await fixture(t,(req,res)=>{assert.equal(req.method,'GET');assert.equal(req.url,`/exec/${execId}/json`);inspections++;res.end(JSON.stringify({Running:running,ExitCode:running?null:0}));observed.resolve();});
 broker.unconfirmedExecutions.add(execId);
 const draining=broker.shutdown(server);t.after(()=>clearInterval(broker.drainTimer));
 await observed.promise;await pending(draining);assert.equal(broker.unconfirmedExecutions.has(execId),true);
 running=false;await draining;assert.ok(inspections>=2);assert.equal(broker.unconfirmedExecutions.size,0);assert.equal(broker.drainUncertain,false);
});

test('missing exec or malformed state makes shutdown permanently uncertain rather than releasing writer',{timeout:5000},async t=>{
 for(const mode of ['missing','malformed']){
  const observed=deferred();let good=false;
  const execId='c'.repeat(64);
  const {broker,server}=await fixture(t,(req,res)=>{
   if(req.url==='/later-read'){res.end('{}');return;}
   assert.equal(req.url,`/exec/${execId}/json`);
   if(mode==='missing'&&!good){res.statusCode=404;res.end('{}');}
   else res.end(JSON.stringify(good?{Running:false,ExitCode:0}:{ExitCode:0}));
   observed.resolve();
  });
  broker.unconfirmedExecutions.add(execId);
  const draining=broker.shutdown(server);t.after(()=>clearInterval(broker.drainTimer));
  await observed.promise;await turn();await pending(draining);assert.equal(broker.drainUncertain,true);
  good=true;await broker.daemonJson('GET','/later-read');await broker.checkDrain();
  assert.equal(broker.drainUncertain,true);assert.equal(broker.unconfirmedExecutions.has(execId),true);await pending(draining);
 }
});

test('accepted Caddy exec start restores tracking after concurrent pre-start stopped observation',{timeout:5000},async()=>{
 const broker=new RuntimeBroker();
 const execId='d'.repeat(64),containerId='a'.repeat(64),entered=deferred(),release=deferred();
 broker.executions.set(execId,{container:containerId,caddy:true,expires:Date.now()+60000});broker.unconfirmedExecutions.add(execId);
 broker.container=async()=>{entered.resolve();await release.promise;return {Id:containerId,Name:'/zh-caddy'};};
 broker.daemonJson=async(method,url)=>{assert.equal(method,'GET');assert.equal(url,`/exec/${execId}/json`);return {body:{Running:false,ExitCode:null}};};
 let dispatched=false;
 broker.daemon=async(method,url)=>{assert.equal(method,'POST');assert.equal(url,`/exec/${execId}/start`);assert.equal(broker.unconfirmedExecutions.has(execId),true,'dispatch must atomically re-add an earlier confirmed-not-running exec');dispatched=true;const response=new PassThrough();response.resume();response.end();return response;};
 broker.pipe=async()=>{};
 const start=broker.execRequest({method:'POST'},{},execId,'start',new URL(`http://runtime/exec/${execId}/start`),Buffer.from('{}'));
 await entered.promise;assert.equal(await broker.confirmExecution(execId),true);assert.equal(broker.unconfirmedExecutions.has(execId),false);
 release.resolve();await start;assert.equal(dispatched,true);assert.equal(broker.unconfirmedExecutions.has(execId),true);
});

test('exec creation reserves its final slot before awaited daemon work so concurrent creates cannot oversubscribe',{timeout:5000},async()=>{
 const broker=new RuntimeBroker();
 const containerId='a'.repeat(64),execId='e'.repeat(64),entered=deferred(),release=deferred();
 for(let i=0;i<255;i++)broker.unconfirmedExecutions.add(i.toString(16).padStart(64,'0'));
 broker.container=async()=>({Id:containerId,Name:'/zh-caddy'});
 let creates=0;
 broker.daemonJson=async(method,url)=>{assert.equal(method,'POST');assert.equal(url,`/containers/${containerId}/exec`);creates++;entered.resolve();await release.promise;return {statusCode:201,body:{Id:execId}};};
 broker.json=()=>{};
 const bytes=Buffer.from(JSON.stringify({Cmd:['caddy','validate','--config','/etc/caddy/Caddyfile.next','--adapter','caddyfile'],AttachStdout:true,AttachStderr:true}));
 const create=()=>broker.containerRequest({method:'POST'},{},containerId,'exec',new URL(`http://runtime/containers/${containerId}/exec`),bytes);
 const accepted=create();await entered.promise;assert.equal(broker.pendingExecutions,1);
 await assert.rejects(create(),{statusCode:403});assert.equal(creates,1);assert.equal(broker.unconfirmedExecutions.size,255);
 release.resolve();await accepted;assert.equal(broker.pendingExecutions,0);assert.equal(broker.unconfirmedExecutions.size,256);assert.equal(broker.unconfirmedExecutions.has(execId),true);
});

test('stale not-running inspection cannot erase a newer dispatch epoch',{timeout:5000},async()=>{
 const broker=new RuntimeBroker();
 const execId='f'.repeat(64),entered=deferred(),release=deferred();
 broker.trackExecution(execId);
 let reads=0;
 broker.daemonJson=async(method,url)=>{assert.equal(method,'GET');assert.equal(url,`/exec/${execId}/json`);reads++;if(reads===1){entered.resolve();await release.promise;}return {body:{Running:false,ExitCode:0}};};
 const stale=broker.confirmExecution(execId);await entered.promise;
 broker.trackExecution(execId);release.resolve();assert.equal(await stale,false);assert.equal(broker.unconfirmedExecutions.has(execId),true,'old response must not erase a later accepted start');
 assert.equal(await broker.confirmExecution(execId),true);assert.equal(broker.unconfirmedExecutions.has(execId),false);assert.equal(reads,2);
});

test('in-flight exec start cannot be forgotten and release requires fresh stopped confirmation',{timeout:5000},async()=>{
 const broker=new RuntimeBroker(),execId='a'.repeat(64);
 broker.daemonJson=async()=>({body:{Running:false,ExitCode:0}});
 broker.trackExecution(execId);
 const release=broker.beginExecution(execId);
 assert.equal(await broker.confirmExecution(execId),false);assert.equal(broker.unconfirmedExecutions.has(execId),true);
 release();release();
 assert.equal(await broker.confirmExecution(execId),true);assert.equal(broker.unconfirmedExecutions.has(execId),false);
});

test('false inspection issued during start cannot clear exec even if it returns after transport release',{timeout:5000},async()=>{
 const broker=new RuntimeBroker(),execId='b'.repeat(64),entered=deferred(),reply=deferred();
 let reads=0;
 broker.daemonJson=async()=>{reads++;if(reads===1){entered.resolve();await reply.promise;}return {body:{Running:false,ExitCode:0}};};
 const release=broker.beginExecution(execId);
 const stale=broker.confirmExecution(execId);await entered.promise;
 release();reply.resolve();assert.equal(await stale,false);assert.equal(broker.unconfirmedExecutions.has(execId),true);
 assert.equal(await broker.confirmExecution(execId),true);assert.equal(broker.unconfirmedExecutions.has(execId),false);
});


test('actual Caddy dispatch retains exec tracking for the full streamed start response',{timeout:5000},async()=>{
 const broker=new RuntimeBroker(),execId='c'.repeat(64),response=new PassThrough();
 broker.executions.set(execId,{container:'a'.repeat(64),caddy:true,expires:Date.now()+60000});
 broker.container=async()=>({Name:'/zh-caddy'});
 broker.daemonJson=async()=>({body:{Running:false,ExitCode:0}});
 broker.daemon=async()=>response;
 broker.pipe=async(_reply,stream)=>{assert.equal(stream,response);stream.resume();};
 await broker.execRequest({method:'POST'},{},execId,'start',new URL(`http://runtime/exec/${execId}/start`),Buffer.from('{}'));
 assert.equal(await broker.confirmExecution(execId),false,'open Docker start response must retain the exec even after handler returns');
 const ended=new Promise(resolve=>response.once('end',resolve));response.end('completed');await ended;
 assert.equal(await broker.confirmExecution(execId),true);assert.equal(broker.unconfirmedExecutions.has(execId),false);
});
