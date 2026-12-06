import assert from 'node:assert/strict';
import {test} from 'node:test';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import Docker from '../../backend/node_modules/dockerode/lib/docker.js';
import tar from '../../backend/node_modules/tar-stream/index.js';
import {createHash} from 'node:crypto';
import {RuntimeBroker,runtimeLimits} from '../server.mjs';
import {projectSpec} from './fixtures.mjs';

const id='123e4567-e89b-42d3-a456-426614174000';
const containerId='a'.repeat(64),execId='b'.repeat(64);
const limits={memoryMb:128,cpu:0.25,pids:64,running:60,net2ftp:4,projects:360,
 hostMemoryReserveMb:2048,sftpNetwork:'zawertun-egress'};

test('runtime configuration rejects invalid resource limits and unexpected SFTP networks',()=>{
 assert.deepEqual(runtimeLimits({}),{...limits,running:30,projects:300,hostMemoryReserveMb:3072});
 assert.equal(runtimeLimits({MAX_USERS:'30',MAX_PROJECTS:'12'}).projects,360);
 assert.equal(runtimeLimits({MAX_TOTAL_PROJECTS:'300',MAX_USERS:'30',MAX_PROJECTS:'12'}).projects,300);
 assert.equal(runtimeLimits({MAX_RUNNING:'60'}).running,60);
 assert.equal(runtimeLimits({ZAWERTUN_NATIVE_SFTP_NETWORK:'zawertun-sftp'}).sftpNetwork,'zawertun-sftp');
 for(const [name,values] of Object.entries({
  PROJECT_MEMORY_MB:['0','4097','Infinity'],PROJECT_CPU:['0','4.1','NaN'],
  PROJECT_PIDS:['-1','513','1.5'],MAX_RUNNING:['0','301'],NET2FTP_MAX_RUNNING:['0','91'],
  HOST_MEMORY_RESERVE_MB:['0','511','NaN'],MAX_USERS:['0','10001'],MAX_PROJECTS:['-1','101'],MAX_TOTAL_PROJECTS:['-1','10001'],
  ZAWERTUN_NATIVE_SFTP_NETWORK:['','host','zawertun-sfpt'],
 }))for(const value of values)assert.throws(()=>runtimeLimits({[name]:value}),Error,`${name}=${value}`);
});

test('300 runtime slots are configurable without unbounded Docker inspections',async()=>{
 const configured=runtimeLimits({MAX_RUNNING:'300'});
 assert.equal(configured.running,300);
 const mib=1024*1024;
 const broker=new RuntimeBroker({limits:{...configured,hostMemoryReserveMb:512}});
 const rows=Array.from({length:300},(_,i)=>({Id:String(i),Names:[`/zh-p-${id}`],Labels:{'zawertun.project':id}}));
 broker.allContainers=async()=>rows;
 broker.daemonJson=async()=>({body:{MemTotal:16384*mib}});
 let active=0,peak=0,checked=0;
 broker.container=async()=>{active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,1));active--;checked++;return {HostConfig:{Memory:32*mib}};};
 assert.equal((await broker.memoryCapacity(32*mib)).length,300);
 assert.equal(checked,300);
 assert.ok(peak<=8);
 broker.daemonJson=async()=>({body:{MemTotal:10240*mib}});
 await assert.rejects(broker.memoryCapacity(256*mib),{statusCode:409,message:'Host memory budget reached'});
});

function close(server){
 server.closeAllConnections();
 return new Promise(resolve=>server.close(resolve));
}

async function harness(t,{hostMemory=4096*1024*1024,images=[],approvedImageId='sha256:'+'d'.repeat(64),projectNetwork}={}){
 const directory=await mkdtemp(path.join(os.tmpdir(),'zh-runtime-'));
 const daemonPath=path.join(directory,'daemon.sock'),brokerPath=path.join(directory,'runtime.sock');
 const requests=[];
 const upgradedSockets=new Set();
 const fake=http.createServer(async(req,res)=>{
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  requests.push({method:req.method,url:req.url,bytes:Buffer.concat(chunks)});
  const url=new URL(req.url,'http://daemon');
  res.setHeader('content-type','application/json');
  if(url.pathname==='/containers/json')res.end('[]');
  else if(url.pathname==='/images/json')res.end(JSON.stringify(images));
  else if(url.pathname.endsWith('/json')&&url.pathname.startsWith('/containers/')){
   const name=url.pathname.split('/')[2];
   const actual=name==='zh-caddy'?'zh-caddy':`zh-p-${id}`;
   res.end(JSON.stringify({Id:containerId,Name:'/'+actual,Image:'sha256:'+ 'd'.repeat(64),Config:{Hostname:'school-site',Labels:{'zawertun.project':id},Env:['SECRET=hidden']},
    State:{Running:true,Status:'running'},HostConfig:{Binds:['secret']},NetworkSettings:{Networks:{},Ports:{}}}));
  }else if(/^\/images\/(?:zawertun\/(?:php|static):(?:local|pkg-[0-9a-f]{16})|zawertun\/sftp:local)\/json$/.test(url.pathname)){
   const imageId=typeof approvedImageId==='function'?approvedImageId(url.pathname):approvedImageId;
   res.end(JSON.stringify({Id:imageId,Config:{Env:['SECRET=hidden'],Cmd:['private-command']},RootFS:{Layers:['private-layer']}}));
  }
  else if(url.pathname===`/networks/zh-net-${id}`){res.end(JSON.stringify(projectNetwork??{Id:'e'.repeat(64),Name:`zh-net-${id}`,Driver:'bridge',Internal:true,Options:{'com.docker.network.bridge.name':'zh'+id.replaceAll('-','').slice(0,10)},Labels:{'zawertun.project':id},Containers:{[containerId]:{Name:'zh-caddy'}}}));}
  else if(url.pathname==='/networks/zawertun-egress'){res.end(JSON.stringify({Id:'e'.repeat(64),Name:'zawertun-egress',Driver:'bridge',Internal:false,Options:{'com.docker.network.bridge.enable_icc':'true'},Containers:{secretPeer:{Name:'private-peer'}}}));}
  else if(url.pathname==='/containers/create'){res.statusCode=201;res.end(JSON.stringify({Id:containerId}));}
  else if(url.pathname.endsWith('/exec')){res.statusCode=201;res.end(JSON.stringify({Id:execId}));}
  else if(url.pathname===`/exec/${execId}/start`){res.end('validation output');}
  else if(url.pathname===`/exec/${execId}/json`){res.end(JSON.stringify({ExitCode:0}));}
  else if(url.pathname==='/build'){res.end(JSON.stringify({stream:'built\n'})+'\n');}
  else if(url.pathname==='/info'){res.end(JSON.stringify({NCPU:2,MemTotal:hostMemory,ContainersRunning:200,DockerRootDir:'/private'}));}
  else{res.statusCode=404;res.end(JSON.stringify({message:'unexpected fake endpoint'}));}
 });
 fake.on('upgrade',(req,socket,head)=>{
  upgradedSockets.add(socket);
  socket.on('close',()=>upgradedSockets.delete(socket));
  const expected=Number(req.headers['content-length']);
  let bytes=head;
  const ready=()=>{
   if(bytes.length<expected)return;
   assert.equal(req.url,`/exec/${execId}/start`);
   assert.deepEqual(JSON.parse(bytes.subarray(0,expected).toString()),{hijack:true,stdin:true,Tty:true});
   socket.off('data',read);req.off('data',read);
   socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
   socket.on('data',chunk=>socket.write(Buffer.from('echo: '+chunk.toString())));
  };
  const read=chunk=>{bytes=Buffer.concat([bytes,chunk]);ready();};
  socket.on('data',read);req.on('data',read);req.resume();socket.resume();ready();
 });
 const broker=new RuntimeBroker({socketPath:daemonPath,limits}).server();
 await new Promise(resolve=>fake.listen(daemonPath,resolve));
 await new Promise(resolve=>broker.listen(brokerPath,resolve));
 t.after(async()=>{
  for(const socket of upgradedSockets)socket.destroy();
  await close(broker);await close(fake);await rm(directory,{recursive:true});
 });
 return {docker:new Docker({socketPath:brokerPath}),requests,fake,brokerPath};
}

test('Dockerode create and inspect cross the broker without exposing environment secrets',async t=>{
 const {docker,requests}=await harness(t);
 await docker.createContainer(projectSpec());
 assert.equal(requests.filter(req=>req.url.startsWith('/containers/create')).length,1);
 const result=await docker.getContainer(`zh-p-${id}`).inspect();
 assert.equal(result.Name,`/zh-p-${id}`);
 assert.equal(result.Config.Env,undefined);
 assert.equal(result.HostConfig,undefined);
 await assert.rejects(docker.createContainer({...projectSpec(),HostConfig:{Privileged:true}}),{statusCode:403});
});

test('Dockerode Caddy validation streams and returns exit status',async t=>{
 const {docker}=await harness(t);
 const exec=await docker.getContainer('zh-caddy').exec({Cmd:['caddy','validate','--config','/etc/caddy/Caddyfile.next','--adapter','caddyfile'],AttachStdout:true,AttachStderr:true});
 const stream=await exec.start({});
 let output='';
 for await(const chunk of stream)output+=chunk;
 assert.equal(output,'validation output');
 assert.equal((await exec.inspect()).ExitCode,0);
 await assert.rejects(docker.getContainer('zh-caddy').exec({Cmd:['sh']}),{statusCode:403});
});

test('package build permits the exact tar-stream archive emitted by the backend',async t=>{
 const {docker}=await harness(t);
 const selected=['curl','git'];
 const tag='zawertun/php:pkg-'+createHash('sha256').update(selected.join(',')).digest('hex').slice(0,16);
 const archive=tar.pack();
 archive.entry({name:'Dockerfile'},'FROM zawertun/php:local\nLABEL zawertun.package-image="true"\nUSER root\nRUN apk add --no-cache curl git\nUSER 1000:1000\n');
 archive.finalize();
 const stream=await docker.buildImage(archive,{t:tag,rm:true,forcerm:true,memory:512*1024*1024});
 let output='';
 for await(const chunk of stream)output+=chunk;
 assert.match(output,/built/);
});

test('package builds cannot consume the host memory reserve',async t=>{
 const {docker,requests}=await harness(t,{hostMemory:(2048+511)*1024*1024});
 const tag='zawertun/php:pkg-'+createHash('sha256').update('curl').digest('hex').slice(0,16);
 const archive=tar.pack();
 archive.entry({name:'Dockerfile'},'FROM zawertun/php:local\nLABEL zawertun.package-image="true"\nUSER root\nRUN apk add --no-cache curl\nUSER 1000:1000\n');
 archive.finalize();
 await assert.rejects(docker.buildImage(archive,{t:tag,rm:true,forcerm:true,memory:512*1024*1024}),{statusCode:409});
 assert.ok(requests.every(request=>!request.url.startsWith('/build')));
});

test('package builds stop before Docker when the managed image cache is full',async t=>{
 const images=Array.from({length:32},(_,index)=>({Id:String(index),Size:1,RepoTags:null,Labels:{'zawertun.package-image':'true'}}));
 const {docker,requests}=await harness(t,{images});
 const tag='zawertun/php:pkg-'+createHash('sha256').update('curl').digest('hex').slice(0,16);
 const archive=tar.pack();
 archive.entry({name:'Dockerfile'},'FROM zawertun/php:local\nLABEL zawertun.package-image="true"\nUSER root\nRUN apk add --no-cache curl\nUSER 1000:1000\n');
 archive.finalize();
 await assert.rejects(docker.buildImage(archive,{t:tag,rm:true,forcerm:true,memory:512*1024*1024}),{statusCode:409});
 assert.ok(requests.every(request=>!request.url.startsWith('/build')));
});

test('Dockerode terminal hijack forwards validated bidirectional streams',async t=>{
 const {docker}=await harness(t);
 const exec=await docker.getContainer(`zh-p-${id}`).exec({
  Cmd:['/bin/sh','-i'],User:'1000:1000',WorkingDir:'/var/www/html',
  AttachStdin:true,AttachStdout:true,AttachStderr:true,Tty:true,
  Env:['HOME=/var/www/html','PS1=project@school-site:/var/www/html$ '],
 });
 const stream=await exec.start({hijack:true,stdin:true,Tty:true});
 const output=new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>reject(new Error('Terminal output timed out')),3000);
  stream.once('data',bytes=>{clearTimeout(timeout);resolve(bytes.toString());});
  stream.once('error',reject);
 });
 stream.write('hello\n');
 assert.equal(await output,'echo: hello\n');
 stream.destroy();
});

test('forbidden raw Docker API operations never reach the daemon',async t=>{
 const {brokerPath,requests}=await harness(t);
 async function request(url,method='POST',body={}){
  return new Promise((resolve,reject)=>{
   const req=http.request({socketPath:brokerPath,path:url,method,headers:{'content-type':'application/json'}},res=>{
    res.resume();res.on('end',()=>resolve(res.statusCode));
   });
   req.on('error',reject);req.end(JSON.stringify(body));
  });
 }
 for(const url of ['/containers/zh-backend/exec','/containers/zh-caddy/stop','/images/create','/plugins/create','/swarm/init','/system/prune']){
  assert.equal(await request(url),403,url);
 }
 assert.ok(requests.every(req=>req.method==='GET'));
});

test('memory admission keeps the host reserve for every container kind',async()=>{
 const broker=new RuntimeBroker({limits});
 broker.allContainers=async()=>[];
 broker.daemonJson=async()=>({body:{MemTotal:1024*1024*1024}});
 for(const [kind,role] of [['p',undefined],['sftp',undefined],['n2f','app'],['n2f-sftp','sftp'],['n2f-gateway','gateway']]){
  const info={Name:`/zh-${kind}-${id}`,Config:{Labels:{'zawertun.project':id,...(role?{'zawertun.net2ftp':role}:{})}},
   HostConfig:{Memory:32*1024*1024}};
  await assert.rejects(broker.capacity(info),{statusCode:409,message:'Host memory budget reached'});
 }
});

test('memory admission fails closed when host or container reservations cannot be measured',async()=>{
 const mib=1024*1024;
 const broker=new RuntimeBroker({limits:{...limits,hostMemoryReserveMb:512}});
 const info={Id:containerId,Name:`/zh-p-${id}`,Config:{Labels:{'zawertun.project':id}},HostConfig:{Memory:256*mib}};
 const active={Id:'c'.repeat(64),Names:[`/zh-p-${id}`],Labels:{'zawertun.project':id}};
 broker.allContainers=async()=>[active];
 broker.container=async()=>({...info,HostConfig:{Memory:256*mib}});
 broker.daemonJson=async()=>({body:{MemTotal:1024*mib}});
 await broker.capacity(info);
 for(const memory of [undefined,0,-1,Infinity,NaN]){
  await assert.rejects(broker.capacity({...info,HostConfig:{Memory:memory}}),{statusCode:409,message:'Runtime memory reservation unavailable'});
  broker.container=async()=>({...info,HostConfig:{Memory:memory}});
  await assert.rejects(broker.capacity(info),{statusCode:409,message:'Runtime memory reservation unavailable'});
  broker.container=async()=>({...info,HostConfig:{Memory:256*mib}});
 }
 for(const total of [undefined,NaN,Infinity,'1073741824']){
  broker.daemonJson=async()=>({body:{MemTotal:total}});
  await assert.rejects(broker.capacity(info),{statusCode:409,message:'Runtime memory reservation unavailable'});
 }
 broker.daemonJson=async()=>({body:{MemTotal:1024*mib-1}});
 await assert.rejects(broker.capacity(info),{statusCode:409,message:'Host memory budget reached'});
});

test('concurrent project and SFTP starts cannot overbook the host memory budget',async t=>{
 const directory=await mkdtemp(path.join(os.tmpdir(),'zh-runtime-memory-'));
 const daemonPath=path.join(directory,'daemon.sock'),brokerPath=path.join(directory,'runtime.sock');
 const ids=['123e4567-e89b-42d3-a456-426614174000','223e4567-e89b-42d3-a456-426614174000','323e4567-e89b-42d3-a456-426614174000'];
 const containers=ids.map((project,index)=>({
  Id:String(index+1).repeat(64),Name:`/zh-${index===2?'sftp':'p'}-${project}`,
  Config:{Labels:{'zawertun.project':project}},
  HostConfig:{Memory:(index===2?32:256)*1024*1024},
  State:{Running:index===0,Status:index===0?'running':'created'},
 }));
 const fake=http.createServer(async(req,res)=>{
  req.resume();
  const url=new URL(req.url,'http://daemon');
  res.setHeader('content-type','application/json');
  if(url.pathname==='/info'){res.end(JSON.stringify({MemTotal:1024*1024*1024}));return;}
  if(url.pathname==='/containers/json'){
   res.end(JSON.stringify(containers.filter(row=>row.State.Running).map(row=>({
    Id:row.Id,Names:[row.Name],Labels:row.Config.Labels,State:'running',
   }))));return;
  }
  const match=/^\/containers\/([^/]+)\/(json|start)$/.exec(url.pathname);
  const info=match&&containers.find(row=>row.Id===match[1]||row.Name.slice(1)===match[1]);
  if(!info){res.statusCode=404;res.end('{}');return;}
  if(match[2]==='json'){res.end(JSON.stringify(info));return;}
  info.State.Running=true;info.State.Status='running';res.statusCode=204;res.end();
 });
 const broker=new RuntimeBroker({socketPath:daemonPath,limits:{...limits,hostMemoryReserveMb:512}}).server();
 await new Promise(resolve=>fake.listen(daemonPath,resolve));
 await new Promise(resolve=>broker.listen(brokerPath,resolve));
 t.after(async()=>{await close(broker);await close(fake);await rm(directory,{recursive:true});});
 const docker=new Docker({socketPath:brokerPath});
 const results=await Promise.allSettled(containers.slice(1).map(info=>docker.getContainer(info.Id).start()));
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
 const [denial]=results.filter(result=>result.status==='rejected');
 assert.equal(denial.reason.statusCode,409);
 const allocated=containers.filter(row=>row.State.Running).reduce((total,row)=>total+row.HostConfig.Memory,0);
 assert.ok(allocated<=512*1024*1024);
});


test('approved native SFTP image inspection exposes only its immutable ID',async t=>{
 const {docker,requests}=await harness(t);
 const image=await docker.getImage('zawertun/sftp:local').inspect();
 assert.deepEqual(image,{Id:'sha256:'+'d'.repeat(64)});
 await assert.rejects(docker.getImage('zawertun/sftp:pkg-'+ 'a'.repeat(16)).inspect(),{statusCode:403});
 await assert.rejects(docker.getImage('private/secret:local').inspect(),{statusCode:403});
 const info=await docker.getContainer(`zh-p-${id}`).inspect();
 assert.equal(info.Image,'sha256:'+'d'.repeat(64));
 assert.equal(info.Config.Env,undefined);
 assert.ok(requests.every(request=>request.method==='GET'));
});


test('native SFTP network lookup is fixed-name, read-only and omits peers',async t=>{
 const {docker,requests}=await harness(t);
 const info=await docker.getNetwork('zawertun-egress').inspect();
 assert.equal(info.Id,'e'.repeat(64));assert.equal(info.Driver,'bridge');
 assert.equal(info.Containers,undefined);assert.equal(info.Labels,undefined);
 await assert.rejects(docker.getNetwork('zawertun-egress').remove(),{statusCode:403});
 await assert.rejects(docker.getNetwork('zawertun-net').inspect(),{statusCode:403});
 assert.ok(requests.every(request=>request.method==='GET'));
});


test('approved project image references expose only validated immutable IDs',async t=>{
 const {docker,requests}=await harness(t);
 for(const runtime of ['php','static'])for(const suffix of ['local','pkg-'+'a'.repeat(16)]){
  assert.deepEqual(await docker.getImage(`zawertun/${runtime}:${suffix}`).inspect(),{Id:'sha256:'+'d'.repeat(64)});
 }
 for(const name of ['private/secret:local','zawertun/php:latest','zawertun/php:pkg-'+'A'.repeat(16),'sha256:'+'d'.repeat(64)]){
  await assert.rejects(docker.getImage(name).inspect(),{statusCode:403});
 }
 assert.equal(requests.filter(request=>request.url.startsWith('/images/')).length,4);
 const malformed=await harness(t,{approvedImageId:'sha256:short'});
 await assert.rejects(malformed.docker.getImage('zawertun/php:local').inspect(),{statusCode:403});
});

test('pinned project creation independently approves the tag and forwards the original SHA',async t=>{
 const {docker,requests}=await harness(t);
 const approved=await docker.getImage('zawertun/php:local').inspect();
 const spec=projectSpec();
 spec.Image=approved.Id;
 spec.Labels['zawertun.approved-image-ref']='zawertun/php:local';
 await docker.createContainer(spec);
 const imageReads=requests.filter(request=>request.url==='/images/zawertun/php:local/json');
 assert.equal(imageReads.length,2,'creation must not trust the previous client lookup');
 const mutation=requests.find(request=>request.url.startsWith('/containers/create'));
 assert.equal(JSON.parse(mutation.bytes).Image,approved.Id);
 assert.equal(JSON.parse(mutation.bytes).Labels['zawertun.approved-image-ref'],'zawertun/php:local');
});

test('pinned image provenance cannot approve arbitrary IDs or survive retagging',async t=>{
 let reads=0;
 const {docker,requests}=await harness(t,{approvedImageId:()=> 'sha256:'+(++reads===1?'d':'f').repeat(64)});
 const approved=await docker.getImage('zawertun/php:local').inspect();
 const spec=projectSpec();spec.Image=approved.Id;spec.Labels['zawertun.approved-image-ref']='zawertun/php:local';
 await assert.rejects(docker.createContainer(spec),{statusCode:403});
 for(const reference of [undefined,'private/secret:local','sha256:'+'d'.repeat(64)]){
  const invalid=projectSpec();invalid.Image='sha256:'+'d'.repeat(64);
  if(reference!==undefined)invalid.Labels['zawertun.approved-image-ref']=reference;
  await assert.rejects(docker.createContainer(invalid),{statusCode:403});
 }
 const mismatch=projectSpec();mismatch.Labels['zawertun.approved-image-ref']='zawertun/static:local';
 await assert.rejects(docker.createContainer(mismatch),{statusCode:403});
 assert.ok(requests.every(request=>request.method==='GET'));
 assert.equal(reads,2);
});

test('project network inspection requires canonical identity driver bridge and ownership',async t=>{
 const network={Id:'e'.repeat(64),Name:`zh-net-${id}`,Driver:'bridge',Internal:true,
  Options:{'com.docker.network.bridge.name':'zh'+id.replaceAll('-','').slice(0,10)},
  Labels:{'zawertun.project':id},Containers:{[containerId]:{Name:'zh-caddy'}}};
 const {docker}=await harness(t,{projectNetwork:network});
 const observed=await docker.getNetwork(network.Name).inspect();
 assert.equal(observed.Id,network.Id);assert.deepEqual(observed.Options,network.Options);
 assert.equal(observed.Containers[containerId].Name,'zh-caddy','existing cleanup compatibility');
 for(const changed of [{Id:'short'},{Name:`zh-net-${'0'.repeat(8)}-${id.slice(9)}`},{Driver:'overlay'},{Internal:false},{Options:{}},{Labels:{'zawertun.project':'foreign'}},{Labels:{...network.Labels,'zawertun.net2ftp':'private'}}]){
  const denied=await harness(t,{projectNetwork:{...network,...changed}});
  await assert.rejects(denied.docker.getNetwork(network.Name).inspect(),{statusCode:403});
 }
});
