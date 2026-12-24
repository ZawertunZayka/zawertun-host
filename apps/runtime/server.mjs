import http from 'node:http';
import {mkdir,chmod,unlink} from 'node:fs/promises';
import {fstatSync,lstatSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {
 containerIdentity,containerSpec,networkIdentity,networkSpec,volumeIdentity,volumeSpec,
 execSpec,networkAttachment,validatePackageBuild,packageImageBudget,projectImageReference,exact,requirePolicy,denied,
} from './policy.mjs';

const token=/^(?:[0-9a-f]{64}|zh-[a-z0-9-]{1,100})$/;
const empty=Buffer.alloc(0);

function integer(value,fallback,min,max){
 const result=Number(value??fallback);
 if(!Number.isInteger(result)||result<min||result>max)throw new Error('Invalid runtime limit');
 return result;
}

export function runtimeLimits(env=process.env){
 const cpu=Number(env.PROJECT_CPU??0.25);
 if(!Number.isFinite(cpu)||cpu<0.05||cpu>4)throw new Error('Invalid runtime CPU limit');
 const sftpNetwork=env.ZAWERTUN_NATIVE_SFTP_NETWORK??'zawertun-egress';
 if(!['zawertun-egress','zawertun-sftp'].includes(sftpNetwork))throw new Error('Invalid runtime SFTP network');
 return {
  memoryMb:integer(env.PROJECT_MEMORY_MB,128,32,4096),cpu,
  pids:integer(env.PROJECT_PIDS,64,8,512),
  running:integer(env.MAX_RUNNING,30,1,300),
  net2ftp:integer(env.NET2FTP_MAX_RUNNING,4,1,90),
  hostMemoryReserveMb:integer(env.HOST_MEMORY_RESERVE_MB,3072,512,1048576),
  projects:Math.max(1,env.MAX_TOTAL_PROJECTS===undefined
   ? integer(env.MAX_USERS,300,1,10000)*integer(env.MAX_PROJECTS,1,0,100)
   : integer(env.MAX_TOTAL_PROJECTS,300,0,10000)),
  sftpNetwork,
 };
}

function upstreamError(code){
 return Object.assign(new Error(code===404?'Runtime resource not found':'Docker runtime unavailable'),{statusCode:code});
}

async function readBody(request,max=32768){
 let size=0;
 const chunks=[];
 for await(const chunk of request){
  size+=chunk.length;
  if(size>max)throw Object.assign(new Error('Runtime request is too large'),{statusCode:413});
  chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}

function jsonBody(bytes){
 if(!bytes.length)return {};
 const result=JSON.parse(bytes.toString());
 requirePolicy(result!==null&&typeof result==='object'&&!Array.isArray(result));
 return result;
}

async function upgradedBody(request,socket,head){
 const length=Number(request.headers['content-length']);
 requirePolicy(!request.headers['transfer-encoding']&&Number.isInteger(length)&&length>0&&length<=1024);
 requirePolicy(head.length<=length);
 if(head.length===length)return head;
 return new Promise((resolve,reject)=>{
  const chunks=[head];
  let received=head.length;
  const cleanup=()=>{
   clearTimeout(timer);socket.off('data',data);request.off('data',data);
   socket.off('error',error);socket.off('close',closed);
  };
  const error=cause=>{cleanup();reject(cause);};
  const closed=()=>error(new Error('Upgrade stream closed'));
  const data=chunk=>{
   received+=chunk.length;
   if(received>length){error(denied());return;}
   chunks.push(chunk);
   if(received===length){cleanup();resolve(Buffer.concat(chunks));}
  };
  const timer=setTimeout(()=>error(new Error('Upgrade request timed out')),5000);
  request.on('data',data);socket.on('data',data);
  socket.once('error',error);socket.once('close',closed);
  request.resume();socket.resume();
 });
}

export class RuntimeBroker {
 constructor({socketPath='/var/run/docker.sock',limits=runtimeLimits()}={}){
  this.socketPath=socketPath;
  this.limits=limits;
  this.executions=new Map();
  this.queue=Promise.resolve();
  this.pending=0;
  this.draining=false;
  this.drainUncertain=false;
  this.activeHandlers=0;
  this.activeDaemon=0;
  this.upgradedSockets=new Set();
  this.unconfirmedExecutions=new Set();
  this.pendingExecutions=0;
  this.executionEpochs=new Map();
  this.executionStarts=new Map();
 }

 // A closed HTTP listener is not proof that accepted Docker work finished.
 // Premature mutation transport failure is sticky: only independent recovery
 // may establish its outcome. Never release the writer by a drain timeout.
 daemonLifetime(method){
  this.activeDaemon++;
  let done=false;
  return uncertain=>{
   if(done)return;done=true;
   if(uncertain&&method!=='GET')this.drainUncertain=true;
   this.activeDaemon--;
  };
 }
 trackExecution(id){
  this.unconfirmedExecutions.add(id);
  this.executionEpochs.set(id,Symbol('exec-dispatch'));
 }
 beginExecution(id){
  this.trackExecution(id);
  this.executionStarts.set(id,(this.executionStarts.get(id)??0)+1);
  let released=false;
  return ()=>{
   if(released)return;released=true;
   const remaining=this.executionStarts.get(id)-1;
   if(remaining)this.executionStarts.set(id,remaining);else this.executionStarts.delete(id);
   // A false observation made during dispatch is not confirmation afterwards.
   this.executionEpochs.set(id,Symbol('exec-response-complete'));
  };
 }
 executionResponse(response,release){
  response.once('end',release);response.once('error',release);response.once('close',release);
  return response;
 }
 forgetExecution(id,epoch){
  if(this.executionStarts.has(id)||this.executionEpochs.get(id)!==epoch)return false;
  this.unconfirmedExecutions.delete(id);this.executionEpochs.delete(id);return true;
 }
 async confirmExecution(id){
  const epoch=this.executionEpochs.get(id);
  const {body}=await this.daemonJson('GET',`/exec/${id}/json`);
  if(typeof body?.Running!=='boolean')throw new Error('Unconfirmed Docker exec state');
  if(!body.Running)return this.forgetExecution(id,epoch);
  return false;
 }
 shutdown(server){
  if(this.drainPromise)return this.drainPromise;
  this.draining=true;
  this.drainPromise=new Promise(resolve=>{this.finishDrain=resolve;});
  this.listenerClosed=false;
  server.close(()=>{this.listenerClosed=true;void this.checkDrain();});
  // Ref'ed intentionally: uncertainty must retain the process and kernel lease.
  this.drainTimer=setInterval(()=>void this.checkDrain(),250);
  void this.checkDrain();
  return this.drainPromise;
 }
 async checkDrain(){
  if(this.checkingDrain||!this.listenerClosed||this.drainUncertain||this.activeHandlers||this.activeDaemon||this.upgradedSockets.size||this.pending)return;
  this.checkingDrain=true;
  try{
   for(const id of this.unconfirmedExecutions){
    if(!await this.confirmExecution(id))return;
   }
   if(!this.drainUncertain&&!this.activeHandlers&&!this.activeDaemon&&!this.upgradedSockets.size&&!this.pending){
    clearInterval(this.drainTimer);this.finishDrain();
   }
  }catch{this.drainUncertain=true;}
  finally{this.checkingDrain=false;}
 }

 serialized(operation){
  if(this.pending>=32)return Promise.reject(Object.assign(new Error('Runtime queue is full'),{statusCode:503}));
  this.pending++;
  const next=this.queue.then(operation).finally(()=>{this.pending--;});
  this.queue=next.catch(()=>{});
  return next;
 }

 async daemon(method,path,body,contentType='application/json'){
  const bytes=body===undefined?undefined:Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body));
  const finish=this.daemonLifetime(method);
  return new Promise((resolve,reject)=>{
   const request=http.request({socketPath:this.socketPath,method,path,timeout:30000,
    headers:bytes?{'content-type':contentType,'content-length':bytes.length}:{}},response=>{
     response.once('end',()=>finish(false));
     response.once('error',()=>finish(true));
     response.once('close',()=>{if(!response.readableEnded)finish(true);});
     resolve(response);
    });
   request.on('timeout',()=>request.destroy(new Error('Docker request timed out')));
   request.on('error',error=>{finish(true);reject(error);});
   request.end(bytes);
  });
 }

 async daemonJson(method,path,body){
  const response=await this.daemon(method,path,body);
  const bytes=await readBody(response,8*1024*1024);
  if(response.statusCode>=400){
   const error=upstreamError(response.statusCode);
   // Existing callers use this Docker condition for idempotent attachment.
   if(bytes.toString().includes('already exists'))error.message='Network endpoint already exists';
   throw error;
  }
  return {statusCode:response.statusCode,body:bytes.length?JSON.parse(bytes.toString()):null};
 }

 async container(reference,{special=false}={}){
  requirePolicy(token.test(reference));
  const {body}=await this.daemonJson('GET',`/containers/${reference}/json`);
  const name=String(body.Name).replace(/^\//,'');
  if(!special||!['zh-caddy','zh-mariadb'].includes(name))containerIdentity(body);
  return body;
 }

 async network(reference){
  requirePolicy(token.test(reference));
  const {body}=await this.daemonJson('GET',`/networks/${reference}`);
  networkIdentity(body);
  return body;
 }

 async volume(reference){
  requirePolicy(token.test(reference));
  const {body}=await this.daemonJson('GET',`/volumes/${reference}`);
  volumeIdentity(body);
  return body;
 }

 async allContainers(running=false){
  const filters={label:['zawertun.project']};
  if(running)filters.status=['running'];
  const query=new URLSearchParams({all:running?'false':'true',filters:JSON.stringify(filters)});
  const {body}=await this.daemonJson('GET','/containers/json?'+query);
  return body.filter(info=>{
   try{containerIdentity({Name:info.Names?.[0],Config:{Labels:info.Labels}});return true;}
   catch{return false;}
  });
 }

 async memoryCapacity(requested){
  const running=await this.allContainers(true);
  const {body:host}=await this.daemonJson('GET','/info');
  // Keep Docker inspection concurrency bounded even with hundreds of projects.
  // Admission remains serialized, and every live container is still checked.
  const active=new Array(running.length);
  let next=0;
  await Promise.all(Array.from({length:Math.min(8,running.length)},async()=>{
   while(next<running.length){
    const index=next++;
    active[index]=await this.container(running[index].Id);
   }
  }));
  const reservations=active.map(container=>container.HostConfig?.Memory);
  const bounded=memory=>Number.isSafeInteger(memory)&&memory>0;
  if(!Number.isSafeInteger(host.MemTotal)||!bounded(requested)||!reservations.every(bounded)){
   throw Object.assign(new Error('Runtime memory reservation unavailable'),{statusCode:409});
  }
  const memoryBudget=host.MemTotal-this.limits.hostMemoryReserveMb*1024*1024;
  const allocated=reservations.reduce((total,memory)=>total+memory,0);
  if(allocated+requested>memoryBudget){
   throw Object.assign(new Error('Host memory budget reached'),{statusCode:409});
  }
  return running;
 }

 async capacity(info){
  const identity=containerIdentity(info);
  const running=await this.memoryCapacity(info.HostConfig?.Memory);
  if(!['p','n2f'].includes(identity.kind))return;
  const count=running.filter(row=>containerIdentity({Name:row.Names[0],Config:{Labels:row.Labels}}).kind===identity.kind).length;
  const limit=identity.kind==='p'?this.limits.running:this.limits.net2ftp;
  if(count>=limit)throw Object.assign(new Error('Runtime capacity reached'),{statusCode:409});
 }

 json(reply,code,body){
  const bytes=body===null?empty:Buffer.from(JSON.stringify(body));
  reply.writeHead(code,{'content-type':'application/json','content-length':bytes.length,'cache-control':'no-store'});
  reply.end(bytes);
 }

 async pipe(reply,response){
  reply.writeHead(response.statusCode,{'content-type':response.headers['content-type']??'application/octet-stream'});
  response.on('error',()=>reply.destroy());
  reply.on('close',()=>response.destroy());
  response.pipe(reply);
 }

 async handle(request,reply){
  try{
   const url=new URL(request.url,'http://runtime');
   const path=url.pathname.replace(/^\/v1\.\d+\//,'/');
   // Dockerode repeats array fields when serializing container creation. Only
   // the validated name is forwarded from that query; all other paths reject duplicates.
   if(path!=='/containers/create')requirePolicy(new Set(url.searchParams.keys()).size===Array.from(url.searchParams.keys()).length);
   requirePolicy(!/%|\\|\.\./.test(path));
   const bytes=await readBody(request,path==='/build'?16384:32768);
   if(request.method==='GET'&&path==='/_ping'){
    const response=await this.daemonJson('GET','/info');
    requirePolicy(response.body);
    reply.writeHead(200,{'content-type':'text/plain'});reply.end('OK');return;
   }
   if(request.method==='GET'&&path==='/info'){
    const {body}=await this.daemonJson('GET','/info');
    this.json(reply,200,{NCPU:body.NCPU,MemTotal:body.MemTotal,ContainersRunning:(await this.allContainers(true)).length});return;
   }
   if(request.method==='GET'&&path==='/containers/json'){
    const filters=JSON.parse(url.searchParams.get('filters')??'{}');
    requirePolicy(Object.keys(filters).every(key=>['label','status'].includes(key)));
    const rows=await this.allContainers(filters.status?.includes('running'));
    const labels=filters.label??[];
    requirePolicy(Array.isArray(labels)&&labels.every(label=>['zawertun.project','zawertun.net2ftp=app'].includes(label)));
    this.json(reply,200,rows.filter(info=>labels.every(label=>{
     const [key,value]=label.split('=');return value?info.Labels[key]===value:info.Labels[key]!==undefined;
    })).map(info=>({Id:info.Id,Names:info.Names,Labels:info.Labels,State:info.State,Status:info.Status})));return;
   }
   if(request.method==='GET'&&path==='/networks'){
    const {body}=await this.daemonJson('GET','/networks?'+new URLSearchParams({filters:JSON.stringify({label:['zawertun.project']})}));
    const owned=body.filter(info=>{try{networkIdentity(info);return true;}catch{return false;}});
    const filters=JSON.parse(url.searchParams.get('filters')??'{}');
    exact(filters,{label:['zawertun.net2ftp=ingress']});
    this.json(reply,200,owned.filter(info=>info.Labels['zawertun.net2ftp']==='ingress').map(info=>({Id:info.Id,Name:info.Name,Labels:info.Labels})));return;
   }
   if(request.method==='POST'&&path==='/containers/create'){
    const body=jsonBody(bytes);
    const name=url.searchParams.get('name');
    const pinned=typeof body.Image==='string'&&/^sha256:[0-9a-f]{64}$/.test(body.Image);
    const approved=body.Labels?.['zawertun.approved-image-ref'];
    if(pinned)requirePolicy(projectImageReference(approved));
    // Validate the fixed recipe before any daemon lookup. An explicit tag label
    // is provenance input only; fresh independent lookup below grants approval.
    containerSpec(pinned?{...body,Image:approved}:body,name,this.limits);
    await this.serialized(async()=>{
     if(body.Labels?.['zawertun.net2ftp']){
      const network=await this.network(body.HostConfig.NetworkMode);
      requirePolicy(network.Name===body.HostConfig.NetworkMode&&network.Driver==='bridge');
     }
     if(pinned){
      const image=await this.daemonJson('GET',`/images/${approved}/json`);
      requirePolicy(image.body?.Id===body.Image);
     }
     requirePolicy((await this.allContainers()).length<this.limits.projects*5);
     const response=await this.daemonJson('POST','/containers/create?'+new URLSearchParams({name}),body);
     this.json(reply,response.statusCode,response.body);
    });return;
   }
   if(request.method==='POST'&&path==='/networks/create'){
    const body=networkSpec(jsonBody(bytes));
    await this.serialized(async()=>{
     const {body:networks}=await this.daemonJson('GET','/networks?'+new URLSearchParams({filters:JSON.stringify({label:['zawertun.project']})}));
     requirePolicy(networks.length<this.limits.projects*3);
     const response=await this.daemonJson('POST','/networks/create',body);
     this.json(reply,response.statusCode,response.body);
    });return;
   }
   if(request.method==='POST'&&path==='/volumes/create'){
    const body=volumeSpec(jsonBody(bytes));
    await this.serialized(async()=>{
     const {body:volumes}=await this.daemonJson('GET','/volumes');
     const owned=(volumes.Volumes??[]).filter(info=>{
      try{volumeIdentity(info);return true;}catch{return false;}
     });
     requirePolicy(owned.some(info=>info.Name===body.Name)||owned.length<this.limits.projects*2);
     const response=await this.daemonJson('POST','/volumes/create',body);
     this.json(reply,response.statusCode,{Name:response.body.Name,Labels:response.body.Labels});
    });return;
   }
   if(request.method==='POST'&&path==='/build'){
    validatePackageBuild(bytes,url.searchParams);
    await this.serialized(async()=>{
     await this.memoryCapacity(512*1024*1024);
     const images=await this.daemonJson('GET','/images/json?all=true');
     packageImageBudget(images.body);
     const response=await this.daemon('POST','/build?'+url.searchParams,bytes,'application/x-tar');
     // Keep the build reservation until completion, including client disconnects.
     await new Promise((resolve,reject)=>{
      reply.writeHead(response.statusCode,{'content-type':'application/json'});
      response.on('end',resolve);response.on('error',reject);
      reply.on('close',()=>response.destroy());
      response.on('close',resolve);response.pipe(reply);
     });
    });return;
   }
   let match=/^\/images\/(zawertun\/(?:php|static):(?:local|pkg-[0-9a-f]{16})|zawertun\/sftp:local)\/json$/.exec(path);
   if(request.method==='GET'&&match){
    requirePolicy(url.search==='');
    const response=await this.daemonJson('GET',`/images/${match[1]}/json`);
    requirePolicy(typeof response.body?.Id==='string'&&/^sha256:[0-9a-f]{64}$/.test(response.body.Id));
    const wordpress=match[1]==='zawertun/php:local'&&response.body.Config?.Labels?.['zawertun.wordpress']==='true';
    this.json(reply,200,{Id:response.body.Id,...(wordpress?{Config:{Labels:{'zawertun.wordpress':'true'}}}:{})});return;
   }
   match=/^\/containers\/([^/]+)\/(json|start|stop|restart|kill|logs|exec)$/.exec(path);
   if(match){await this.containerRequest(request,reply,match[1],match[2],url,bytes);return;}
   match=/^\/containers\/([^/]+)$/.exec(path);
   if(request.method==='DELETE'&&match){
    const info=await this.container(match[1]);
    exact(Object.fromEntries(url.searchParams),{force:'true'});
    const response=await this.daemonJson('DELETE',`/containers/${info.Id}?force=true`);
    this.json(reply,response.statusCode,response.body);return;
   }
   match=/^\/networks\/([^/]+)(?:\/(connect|disconnect))?$/.exec(path);
   if(match){await this.networkRequest(request,reply,match[1],match[2],bytes);return;}
   match=/^\/volumes\/([^/]+)$/.exec(path);
   if(match){
    const info=await this.volume(match[1]);
    if(request.method==='GET'){this.json(reply,200,{Name:info.Name,Labels:info.Labels});return;}
    if(request.method==='DELETE'){
     const response=await this.daemonJson('DELETE',`/volumes/${info.Name}`);
     this.json(reply,response.statusCode,response.body);return;
    }
   }
   match=/^\/exec\/([0-9a-f]{64})\/(json|start|resize)$/.exec(path);
   if(match){await this.execRequest(request,reply,match[1],match[2],url,bytes);return;}
   throw denied();
  }catch(error){
   if(reply.headersSent){reply.destroy();return;}
   this.json(reply,error.statusCode??500,{message:error.statusCode?error.message:'Runtime service unavailable'});
  }
 }

 async containerRequest(request,reply,reference,action,url,bytes){
  const info=await this.container(reference,{special:['json','exec','kill'].includes(action)});
  const name=String(info.Name).replace(/^\//,'');
  if(request.method==='GET'&&action==='json'){
   this.json(reply,200,{
    Id:info.Id,Name:info.Name,Image:info.Image,State:{Running:info.State.Running,Status:info.State.Status,ExitCode:info.State.ExitCode,StartedAt:info.State.StartedAt,
     // Do not forward probe logs or host diagnostics across the broker.
     ...(name.startsWith('zh-n2f-gateway-')?{Health:{Status:info.State.Health?.Status==='healthy'?'healthy':'unavailable'}}:{})},
    Config:{Hostname:info.Config.Hostname,Labels:info.Config.Labels},
    NetworkSettings:{Networks:info.NetworkSettings.Networks,Ports:info.NetworkSettings.Ports},
   });return;
  }
  if(request.method==='POST'&&action==='kill'){
   requirePolicy(name==='zh-caddy');
   exact(Object.fromEntries(url.searchParams),{signal:'SIGUSR1'});
   const result=await this.daemonJson('POST',`/containers/${info.Id}/kill?signal=SIGUSR1`);
   this.json(reply,result.statusCode,result.body);return;
  }
  if(request.method==='POST'&&['start','stop','restart'].includes(action)){
   const query=Object.fromEntries(url.searchParams);
   if(action==='start')exact(query,{});
   else requirePolicy(Object.keys(query).every(key=>key==='t')&&/^[0-9]$/.test(query.t??'5'));
   await this.serialized(async()=>{
    const current=await this.container(info.Id);
    if(action!=='stop'&&!current.State.Running)await this.capacity(current);
    const result=await this.daemonJson('POST',`/containers/${info.Id}/${action}?`+new URLSearchParams(query));
    this.json(reply,result.statusCode,result.body);
   });return;
  }
  if(request.method==='GET'&&action==='logs'){
   requirePolicy(containerIdentity(info).kind==='p');
   exact(Object.fromEntries(url.searchParams),{stdout:'true',stderr:'true',tail:'200',timestamps:'true'});
   await this.pipe(reply,await this.daemon('GET',`/containers/${info.Id}/logs?`+url.searchParams));return;
  }
  if(request.method==='POST'&&action==='exec'){
   const body=execSpec(info,jsonBody(bytes));
   const now=Date.now();
   for(const [id,value] of this.executions){if(value.expires<now)this.executions.delete(id);}
   // Closed/expired terminal transport does not prove Docker exec completion.
   if(this.unconfirmedExecutions.size>=256){
    for(const id of [...this.unconfirmedExecutions].slice(0,8))await this.confirmExecution(id);
   }
   requirePolicy(this.executions.size+this.pendingExecutions<256&&this.unconfirmedExecutions.size+this.pendingExecutions<256);
   this.pendingExecutions++;
   try{
   const result=await this.daemonJson('POST',`/containers/${info.Id}/exec`,body);
   if(!/^[0-9a-f]{64}$/.test(result.body?.Id)){this.drainUncertain=true;throw denied();}
   this.trackExecution(result.body.Id);
   this.executions.set(result.body.Id,{
    container:info.Id,caddy:name==='zh-caddy',installer:body.Tty===false,
    expires:now+(name==='zh-caddy'?60000:body.Tty===false?180000:31*60*1000),
   });
   this.json(reply,result.statusCode,result.body);return;
   }finally{this.pendingExecutions--;}
  }
  throw denied();
 }

 async networkRequest(request,reply,reference,action,bytes){
  // Read only the independently configured native-SFTP network. Never expose
  // its peer list, or permit backend mutation of a global infrastructure net.
  if(request.method==='GET'&&!action&&reference===this.limits.sftpNetwork){
   requirePolicy(new URL(request.url,'http://runtime').search==='');
   const {body}=await this.daemonJson('GET',`/networks/${reference}`);
   requirePolicy(body.Name===reference&&body.Driver==='bridge'&&body.Internal===false&&/^[0-9a-f]{64}$/.test(body.Id));
   if(reference==='zawertun-sftp')requirePolicy(body.Options?.['com.docker.network.bridge.enable_icc']==='false'&&body.Options?.['com.docker.network.bridge.name']==='zh-sftp');
   const options={};
   for(const name of ['com.docker.network.bridge.enable_icc','com.docker.network.bridge.name'])if(typeof body.Options?.[name]==='string')options[name]=body.Options[name];
   this.json(reply,200,{Id:body.Id,Name:body.Name,Driver:body.Driver,Internal:body.Internal,Options:options});return;
  }
  const info=await this.network(reference);
  if(request.method==='GET'&&!action){
   requirePolicy(new URL(request.url,'http://runtime').search==='');
   const identity=networkIdentity(info);
   if(identity.kind==='net'){
    const bridge='zh'+identity.id.replaceAll('-','').slice(0,10);
    requirePolicy(/^[0-9a-f]{64}$/.test(info.Id)&&info.Driver==='bridge'&&
     info.Options?.['com.docker.network.bridge.name']===bridge&&
     info.Labels?.['zawertun.net2ftp']===undefined&&
     (reference===info.Name||reference===info.Id));
   }
   // Preserve the existing endpoint/peer projection required by project cleanup
   // and Net2FTP compatibility; this is not a new generic network endpoint.
   this.json(reply,200,info);return;
  }
  if(request.method==='DELETE'&&!action){
   const result=await this.daemonJson('DELETE',`/networks/${info.Id}`);
   this.json(reply,result.statusCode,result.body);return;
  }
  if(request.method==='POST'&&['connect','disconnect'].includes(action)){
   const body=jsonBody(bytes);
   const container=await this.container(body.Container,{special:true});
   networkAttachment(info,container,body,action==='disconnect');
   const result=await this.daemonJson('POST',`/networks/${info.Id}/${action}`,{...body,Container:container.Id});
   this.json(reply,result.statusCode,result.body);return;
  }
  throw denied();
 }

 async execRequest(request,reply,id,action,url,bytes){
  const execution=this.executions.get(id);
  requirePolicy(execution&&execution.expires>Date.now());
  await this.container(execution.container,{special:execution.caddy});
  if(request.method==='GET'&&action==='json'){
   const epoch=this.executionEpochs.get(id);
   const result=await this.daemonJson('GET',`/exec/${id}/json`);
   if(result.body.Running===false&&this.forgetExecution(id,epoch))this.executions.delete(id);
   this.json(reply,200,{Id:id,ExitCode:result.body.ExitCode,Running:result.body.Running});return;
  }
  if(request.method==='POST'&&action==='start'){
   requirePolicy(execution.caddy);
   exact(jsonBody(bytes),{});
   const release=this.beginExecution(id);
   try{await this.pipe(reply,this.executionResponse(await this.daemon('POST',`/exec/${id}/start`,{}),release));}
   catch(error){release();throw error;}
   return;
  }
  if(request.method==='POST'&&action==='resize'){
   requirePolicy(!execution.caddy&&!execution.installer);
   const query=Object.fromEntries(url.searchParams);
   requirePolicy(Object.keys(query).sort().join(',')==='h,w'&&/^\d{1,3}$/.test(query.h)&&/^\d{1,3}$/.test(query.w));
   requirePolicy(Number(query.h)>=5&&Number(query.h)<=100&&Number(query.w)>=20&&Number(query.w)<=300);
   const result=await this.daemonJson('POST',`/exec/${id}/resize?`+url.searchParams);
   this.json(reply,result.statusCode,result.body);return;
  }
  throw denied();
 }

 async upgrade(request,socket,head){
  let upstream,releaseExecution;
  let upgraded=false;
  try{
   const url=new URL(request.url,'http://runtime');
   const path=url.pathname.replace(/^\/v1\.\d+\//,'/');
   const match=/^\/exec\/([0-9a-f]{64})\/start$/.exec(path);
   const execution=match&&this.executions.get(match[1]);
   requirePolicy(execution&&!execution.caddy&&execution.expires>Date.now()&&request.method==='POST');
   exact(Object.fromEntries(url.searchParams),{});
   const bodyPromise=upgradedBody(request,socket,head);
   const [bytes]=await Promise.all([bodyPromise,this.container(execution.container)]);
   // Validate the body before accepting the bidirectional terminal stream.
   exact(jsonBody(bytes),{hijack:true,stdin:true,Tty:!execution.installer});
   if(execution.installer){
    requirePolicy(!execution.started);
    execution.started=true;
   }
   releaseExecution=this.beginExecution(match[1]);
   const finish=this.daemonLifetime('POST');
   upstream=http.request({socketPath:this.socketPath,method:'POST',timeout:30000,path:`/exec/${match[1]}/start`,
    headers:{connection:'Upgrade',upgrade:'tcp','content-type':'application/json','content-length':bytes.length}});
   upstream.on('upgrade',(response,remote,buffer)=>{
    upgraded=true;finish(false);
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n');
    if(buffer.length)socket.write(buffer);
    socket.pipe(remote);remote.pipe(socket);
    const close=()=>{releaseExecution();if(!execution.installer)this.executions.delete(match[1]);socket.destroy();remote.destroy();};
    socket.on('error',close);remote.on('error',close);socket.on('close',close);remote.on('close',close);
    const expiry=setTimeout(close,execution.installer?120000:30*60*1000);expiry.unref();socket.on('close',()=>clearTimeout(expiry));
    if(socket.destroyed)close();
   });
   upstream.on('response',response=>{this.executionResponse(response,releaseExecution);response.once('end',()=>finish(false));response.once('error',()=>finish(true));response.once('close',()=>{if(!response.readableEnded)finish(true);});response.resume();socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');});
   upstream.on('timeout',()=>upstream.destroy(new Error('Docker upgrade timed out')));
   upstream.on('error',()=>{finish(true);if(!upgraded)releaseExecution();socket.destroy();});
   socket.on('error',()=>upstream.destroy());
   socket.once('close',()=>{if(!upgraded)upstream.destroy(new Error('Terminal client disconnected'));});
   upstream.end(bytes);
  }catch{
   releaseExecution?.();upstream?.destroy();
   socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }
 }

 server(){
  const server=http.createServer((request,reply)=>{
   if(this.draining){this.json(reply,503,{message:'Runtime is draining'});return;}
   this.activeHandlers++;
   Promise.resolve().then(()=>this.handle(request,reply)).catch(()=>reply.destroy()).finally(()=>{this.activeHandlers--;});
  });
  server.requestTimeout=15000;server.headersTimeout=10000;
  server.on('upgrade',(request,socket,head)=>{
   if(this.draining){socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');return;}
   this.upgradedSockets.add(socket);
   socket.once('close',()=>this.upgradedSockets.delete(socket));
   this.activeHandlers++;
   Promise.resolve().then(()=>this.upgrade(request,socket,head)).catch(()=>socket.destroy()).finally(()=>{this.activeHandlers--;});
  });
  return server;
 }
}

// This checks launcher FD identity, not standalone proof of flock ownership.
// The fixed image entrypoint acquires the kernel lease; privileged operators
// must not bypass it or give writers different directories.
export function verifyWriterDescriptor(directory=process.env.ZAWERTUN_WRITER_DIRECTORY||'/run/zawertun-writer/private'){
 const parent=lstatSync(directory),path=lstatSync(`${directory}/docker-writer.lock`),opened=fstatSync(9);
 const owner=process.geteuid();
 if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==owner||(parent.mode&0o777)!==0o700
  ||!path.isFile()||path.isSymbolicLink()||path.uid!==owner||(path.mode&0o777)!==0o600||path.nlink!==1
  ||!opened.isFile()||opened.dev!==path.dev||opened.ino!==path.ino||opened.uid!==owner||(opened.mode&0o777)!==0o600||opened.nlink!==1)
  throw new Error('Runtime requires the shared writer launcher');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 verifyWriterDescriptor();
 const socket='/run/zawertun-runtime/runtime.sock';
 await mkdir('/run/zawertun-runtime',{recursive:true,mode:0o750});
 await unlink(socket).catch(error=>{if(error.code!=='ENOENT')throw error;});
 const broker=new RuntimeBroker();
 const server=broker.server();
 server.listen(socket,async()=>{await chmod(socket,0o660);});
 const stop=()=>void broker.shutdown(server).then(()=>process.exit(0));
 process.on('SIGINT',stop);process.on('SIGTERM',stop);
}
