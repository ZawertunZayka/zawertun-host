import {pipeline} from 'node:stream/promises';
import {formType,maxFormBytes,multipartType,maxUpload,type Upload} from './managedForm.js';
import {managedSessions} from './managedSession.js';
import {request, type IncomingMessage} from 'node:http';
import {addAbortListener} from 'node:events';
import type {Socket} from 'node:net';
import type {runtimeActivityClient} from './runtimeActivity.js';

type Binding={
 project:string; owner:string; epoch:string; revision:string; container:string; host:string;
 runtime:string; mode:string; status:string; eligible:boolean;
};
type Read={beforeDispatch?:()=>void;form?:()=>Promise<Buffer|Upload>;session?:string;host:string;method:string;path:string;signal:AbortSignal};
type Sink=(response:IncomingMessage,chunk:Buffer)=>Promise<void>;
type Client=ReturnType<typeof runtimeActivityClient>;
type HttpLease={confirmFinished():Promise<void>;attachHttp?:(container:string,signal:AbortSignal)=>Promise<Socket>};
type Dependencies={
 acquire:(target:Parameters<Client>[0])=>Promise<HttpLease>;
 // Both callbacks are trusted server-side adapters. Never accept an upstream
 // address or container ID from the caller of the public site.
 resolve:(host:string)=>Promise<Binding|null>;
 connect?:(binding:Readonly<Binding>,signal:AbortSignal)=>Promise<Socket>;
};

export class PhpBusy extends Error{
 constructor(){super('PHP_ROUTE_UNAVAILABLE');}
}
function unavailable():never{throw Error('PHP_ROUTE_UNAVAILABLE');}
function active(route:Binding|null,host:string):route is Binding{
 return route!==null&&route.host===host&&route.eligible===true&&
  route.runtime==='php'&&route.mode==='docker'&&route.status==='running'&&
  /^[0-9a-f]{64}$/.test(route.container);
}

// A stalled downstream write must not pin the reader after disconnect.
// Remove the cancellation callback on each completed write.
async function deliver(signal:AbortSignal,sink:Sink,response:IncomingMessage,chunk:Buffer){
 signal.throwIfAborted();
 let listener:ReturnType<typeof addAbortListener>|undefined;
 const aborted=new Promise<never>((_,reject)=>{
  listener=addAbortListener(signal,()=>reject(Error('PHP_DOWNSTREAM_CLOSED')));
 });
 try{await Promise.race([aborted,sink(response,chunk)]);}
 finally{listener?.[Symbol.dispose]();}
}

// Only authenticated project session IDs are translated. No raw cookies, redirects
// or client-selected headers are forwarded. The sink owns downstream policy.
export function managedHttpReader({acquire,resolve,connect}:Dependencies){
 const sessions=managedSessions();
 const owners=new Map<string,number>();
 let pending=0;
 return async function read({beforeDispatch,form:collect,session,host,path,method,signal}:Read,sink:Sink,onHeaders?:(response:IncomingMessage,cookie?:string)=>void){
  if(pending>=32)throw new PhpBusy();
  if(method==='POST'){
   if(typeof collect!=='function')unavailable();
  }else if(!['GET','HEAD'].includes(method)||collect!==undefined)unavailable();
  if(host.length>253||
    !host.includes('.')||!host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))||
    path.length>8192||!/^\/[!-~]*$/.test(path)||path.startsWith('//')||path.includes('\\')||path.includes('#'))unavailable();
  signal.throwIfAborted();
  pending++;
  let admittedOwner:string|undefined;
  try{
   const first=await resolve(host);
   if(!active(first,host))unavailable();
   const binding=Object.freeze({...first});
   signal.throwIfAborted();
   // Charge all aliases and projects to the same SQL identity, before wake.
   const count=owners.get(binding.owner)??0;
   if(count>=8)throw new PhpBusy();
   owners.set(binding.owner,count+1);
   admittedOwner=binding.owner;
   const check=async()=>{
    signal.throwIfAborted();
    const current=await resolve(host);
    if(!active(current,host)||binding.project!==current.project||binding.owner!==current.owner||
       binding.container!==current.container||current.epoch!==binding.epoch||current.revision!==binding.revision)unavailable();
    signal.throwIfAborted();
   };
   // Bind the owner before accepting form data. No PHP lease during upload.
   const form=await collect?.();
   if(collect){
    if(!form)unavailable();
    if(Buffer.isBuffer(form)){
     if(form.length>maxFormBytes)unavailable();
    }else if(!multipartType.test(form.type)||!Number.isSafeInteger(form.length)||form.length<1||form.length>maxUpload)unavailable();
    await check();
   }
   const lease=await acquire({project:binding.project,owner:binding.owner,kind:'http'});
   let socket:Socket|undefined;
   let dispatched=false,finished=false;
   try{
    await check();
    const dial=AbortSignal.any([signal,AbortSignal.timeout(5000)]);
    if(lease.attachHttp)socket=await lease.attachHttp(binding.container,dial);
    else if(connect)socket=await connect(binding,dial);
    else unavailable();
    // The peer can reset while the last authorization query is pending.
    socket.on('error',()=>socket?.destroy());
    await check();
    const upstream=socket;
    if(upstream.destroyed||!upstream.writable||!upstream.readable)unavailable();
    // Once dispatched the client can go away while PHP is still working.
    // Drain a complete response before releasing. Never replay the request.
    const deadline=AbortSignal.timeout(30000);
    const delivery=AbortSignal.any([signal,deadline]);
    const cookie=sessions.upstream(binding,session);
    // Hand off the startup deadline synchronously, before request() can
    // schedule any HTTP bytes. A late successful wake still owns a lease.
    beforeDispatch?.();
    signal.throwIfAborted();
    const response=await new Promise<IncomingMessage>((accept,reject)=>{
     const req=request({method,path,host,headers:{Host:host,Connection:'close',...(cookie?{Cookie:cookie}:{}),
       ...(form?{'Content-Type':Buffer.isBuffer(form)?formType:form.type,'Content-Length':form.length,Origin:'https://'+host}:{})},
      createConnection:()=>upstream,signal:deadline,maxHeaderSize:16384},accept);
     req.once('socket',s=>s.resume());
     req.on('error',()=>reject(Error('PHP_RESPONSE_UNCONFIRMED')));
     req.on('upgrade',(_r,s)=>{s.destroy();reject(Error('PHP_RESPONSE_UNCONFIRMED'));});
     dispatched=true;
     if(form&&!Buffer.isBuffer(form)){
      const source=form.file.createReadStream({start:0,end:form.length-1,autoClose:false});
      void pipeline(source,req,{signal:deadline}).catch(()=>reject(Error('PHP_RESPONSE_UNCONFIRMED')));
     }else req.end(form);
    });
    let failed=false;
    if(!delivery.aborted){
     try{onHeaders?.(response,sessions.downstream(binding,response.headers['set-cookie']));}catch{failed=true;}
    }
    for await(const chunk of response){
     if(!failed&&!signal.aborted){
      try{await deliver(delivery,sink,response,chunk);}catch{failed=true;}
     }
    }
    if(!response.complete)throw Error('PHP_RESPONSE_UNCONFIRMED');
    finished=true;
    signal.throwIfAborted();
    if(failed)throw Error('PHP_DOWNSTREAM_CLOSED');
    return response.statusCode;
   }finally{
    socket?.destroy();
    if(!dispatched||finished)await lease.confirmFinished();
   }
  }finally{
   pending--;
   if(admittedOwner!==undefined){
    const count=owners.get(admittedOwner)!;
    if(count===1)owners.delete(admittedOwner);
    else owners.set(admittedOwner,count-1);
   }
  }
 };
}
