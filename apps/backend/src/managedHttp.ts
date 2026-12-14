import {request, type IncomingMessage} from 'node:http';
import type {Socket} from 'node:net';
import type {runtimeActivityClient} from './runtimeActivity.js';

type Binding={
 project:string; owner:string; epoch:string; revision:string; container:string; host:string;
 runtime:string; mode:string; status:string; eligible:boolean;
};
type Read={host:string;method:string;path:string;signal:AbortSignal};
type Sink=(response:IncomingMessage,chunk:Buffer)=>Promise<void>;
type Client=ReturnType<typeof runtimeActivityClient>;
type Dependencies={
 acquire:(target:Parameters<Client>[0])=>Promise<{confirmFinished():Promise<void>}>;
 // Both callbacks are trusted server-side adapters. Never accept an upstream
 // address or container ID from the caller of the public site.
 resolve:(host:string)=>Promise<Binding|null>;
 connect:(binding:Readonly<Binding>,signal:AbortSignal)=>Promise<Socket>;
};

function unavailable():never{throw Error('PHP_ROUTE_UNAVAILABLE');}
function active(route:Binding|null,host:string):route is Binding{
 return route!==null&&route.host===host&&route.eligible===true&&
  route.runtime==='php'&&route.mode==='docker'&&route.status==='running'&&
  /^[0-9a-f]{64}$/.test(route.container);
}

// Private GET/HEAD transport. No browser cookies, panel credentials, redirects
// or client-selected headers are forwarded. The sink owns downstream policy.
export function managedHttpReader({acquire,resolve,connect}:Dependencies){
 let pending=0;
 return async function read({host,path,method,signal}:Read,sink:Sink){
  if(pending>=32||!['GET','HEAD'].includes(method)||host.length>253||
    !host.includes('.')||!host.split('.').every(label=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))||
    path.length>8192||!/^\/[!-~]*$/.test(path)||path.startsWith('//')||path.includes('\\')||path.includes('#'))unavailable();
  signal.throwIfAborted();
  pending++;
  try{
   const first=await resolve(host);
   if(!active(first,host))unavailable();
   const binding=Object.freeze({...first});
   signal.throwIfAborted();
   const lease=await acquire({project:binding.project,owner:binding.owner,kind:'http'});
   let socket:Socket|undefined;
   let dispatched=false,finished=false;
   const check=async()=>{
    signal.throwIfAborted();
    const current=await resolve(host);
    if(!active(current,host)||binding.project!==current.project||binding.owner!==current.owner||
       binding.container!==current.container||current.epoch!==binding.epoch||current.revision!==binding.revision)unavailable();
    signal.throwIfAborted();
   };
   try{
    await check();
    socket=await connect(binding,AbortSignal.any([signal,AbortSignal.timeout(5000)]));
    await check();
    const upstream=socket;
    if(upstream.destroyed||!upstream.writable||!upstream.readable)unavailable();
    // Once dispatched the client can go away while PHP is still working.
    // Drain a complete response before releasing. Never replay the request.
    const response=await new Promise<IncomingMessage>((accept,reject)=>{
     const req=request({method,path,host,headers:{Host:host,Connection:'close'},
      createConnection:()=>upstream,signal:AbortSignal.timeout(30000),maxHeaderSize:16384},accept);
     req.on('error',()=>reject(Error('PHP_RESPONSE_UNCONFIRMED')));
     req.on('upgrade',(_r,s)=>{s.destroy();reject(Error('PHP_RESPONSE_UNCONFIRMED'));});
     dispatched=true;
     req.end();
    });
    let failed=false;
    for await(const chunk of response){
     if(!failed&&!signal.aborted){
      try{await sink(response,chunk);}catch{failed=true;}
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
  }finally{pending--;}
 };
}
