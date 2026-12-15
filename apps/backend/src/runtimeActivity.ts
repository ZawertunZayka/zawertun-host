/** Internal client. Only use after authorization and exclusive runtime handoff.
 * A disconnected frontend is not confirmation that upstream work ended. */
import {createConnection,type Socket} from 'node:net';
import {once} from 'node:events';
import {request} from 'node:http';
import {lstat,realpath} from 'node:fs/promises';
import {connectTerminal} from './runtimeTerminal.js';
import {dirname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';

export type ActivityKind='http'|'sftp'|'terminal'|'background';
type Target={project:string;owner:string;kind:ActivityKind};
type Handle={attachHttp:(container:string,signal:AbortSignal)=>Promise<Socket>;confirmFinished:()=>Promise<void>;attachTerminal:(signal:AbortSignal)=>ReturnType<typeof connectTerminal>};
const identity=(s:unknown):s is string=>typeof s==='string'&&
 /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s)&&s!=='00000000-0000-0000-0000-000000000000';
function unavailable():never{throw Error('RUNTIME_ACTIVITY_UNAVAILABLE');}
class Unconfirmed extends Error{constructor(){super('RUNTIME_ACTIVITY_UNCONFIRMED');}}

export async function checkSocket(path:string){
 const parent=dirname(path);
 const [dir,file,resolved]=await Promise.all([lstat(parent),lstat(path),realpath(path)]);
 const uid=process.geteuid?.();
 if(!dir.isDirectory()||!file.isSocket()||resolved!==path||uid===undefined||
    dir.uid!==uid||file.uid!==uid||(dir.mode&0o7777)!==0o700||(file.mode&0o7777)!==0o600)unavailable();
}

function send(socketPath:string,path:string,method:'POST'|'GET',timeout:number,kind?:ActivityKind){
 return new Promise<{status:number;body:string}>((resolve,reject)=>{
  const fail=()=>reject(new Unconfirmed());
  const req=request({socketPath,path,method,agent:false,maxHeaderSize:4096,
   signal:AbortSignal.timeout(timeout),headers:{'Content-Type':'application/json'}},res=>{
   const chunks:Buffer[]=[];
   let bytes=0;
   res.on('error',fail);
   res.on('aborted',fail);
   res.on('data',(chunk:Buffer)=>{
    bytes+=chunk.length;
    if(bytes>4096){fail();res.destroy();return;}
    chunks.push(chunk);
   });
   res.on('end',()=>res.complete&&res.statusCode
    ?resolve({status:res.statusCode,body:Buffer.concat(chunks).toString('utf8')}):fail());
  });
  req.on('error',fail);
  req.end(kind?JSON.stringify({kind}):undefined);
 });
}

function view(reply:{status:number;body:string},status:number,kind:ActivityKind,token?:string){
 if(reply.status!==status)unavailable();
 let v;
 try{v=JSON.parse(reply.body);}catch{return unavailable();}
 if(!v||!identity(v.token)||v.kind!==kind||token!==undefined&&token!==v.token||
    !['reserved','starting','active','rejected','failed'].includes(v.state))unavailable();
 return {token:v.token as string,state:v.state as string};
}

export function runtimeActivityClient(socket:string){
 let pending=0;
 return async function acquire({project,owner,kind}:Target):Promise<Handle>{
  if(!identity(project)||!identity(owner)||!['http','sftp','terminal','background'].includes(kind)||pending>=32)unavailable();
  pending++;
  try{
   await checkSocket(socket).catch(unavailable);
   const base=`/v1/projects/${project}/owners/${owner}/activity`;
   const reservation=view(await send(socket,base+'/reserve','POST',5000,kind),201,kind);
   if(reservation.state!=='reserved')unavailable();
   const token=reservation.token,path=base+'/'+token;
   let attached=false;
   let httpClaimed=false;
   const attachHttp=async(container:string,signal:AbortSignal)=>{
    if(kind!=='http'||completion||httpClaimed||!/^[a-f0-9]{64}$/.test(container))unavailable();
    httpClaimed=true;
    const path=dirname(socket)+'/http.sock';
    await checkSocket(path).catch(unavailable);
    signal.throwIfAborted();
    const peer=createConnection({path});
    peer.on('error',()=>peer.destroy());
    try{
     await once(peer,'connect',{signal});
     peer.write(Buffer.concat([Buffer.from([project,owner,token].join('').replaceAll('-',''),'hex'),Buffer.from(container,'ascii')]));
     await once(peer,'readable',{signal});
     const ack=peer.read(1);
     if(!ack||ack[0]!==1||peer.readableLength!==0||completion)unavailable();
     return peer;
    }catch{
     peer.destroy();
     return unavailable();
    }
   };
   const attachTerminal=async(signal:AbortSignal)=>{
    if(kind!=='terminal'||attached||completion)unavailable();
    attached=true;
    const path=dirname(socket)+'/terminal.sock';
    try{
     await checkSocket(path).catch(unavailable);
     return await connectTerminal(path,[project,owner,token],signal);
    }catch{
     // Atomic cancellation races safely with Rust's attach_terminal. Once
     // attached, the manager rejects generic completion and owns recovery.
     await completeUnused();
     throw new Unconfirmed();
    }
   };
   let completion:Promise<void>|undefined;
   const completeUnused=()=>completion??=send(socket,path+'/complete','POST',5000).then(r=>{
    if(r.status!==204)throw new Unconfirmed();
   });
   const confirmFinished=async()=>{
    if(attached)unavailable();
    return completeUnused();
   };
   const deadline=performance.now()+65000;
   let start=true,backoff=50;
   while(performance.now()<deadline){
    const timeout=Math.min(5000,Math.max(1,Math.ceil(deadline-performance.now())));
    const response=await send(socket,start?path+'/start':path,start?'POST':'GET',timeout)
     .catch(error=>{if(error instanceof Unconfirmed)return null;throw error;});
    if(response){
     const {state}=view(response,start?202:200,kind,token);
     if(state==='active')return {confirmFinished,attachTerminal,attachHttp};
     if(state==='rejected'){await confirmFinished();unavailable();}
     if(state==='failed')throw new Unconfirmed();
     start=state==='reserved';
    }else{
     // Query an uncertain start under the same token. Never allocate a
     // second token or infer completion from a transport failure.
     start=false;
    }
    await delay(backoff);
    backoff=Math.min(1000,backoff*2);
   }
   throw new Unconfirmed();
  }finally{pending--;}
 };
}
