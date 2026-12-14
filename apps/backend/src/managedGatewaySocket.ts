import {once} from 'node:events';
import {chmod,lstat,realpath} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {managedGateway} from './managedGateway.js';

// One private, service-owned directory per listener. Never unlink an existing
// socket on startup. A stale endpoint needs separate owner reconciliation.
export async function openManagedGateway(directory:string,read:Parameters<typeof managedGateway>[0],allowForms=false,allowUploads=false){
 const info=await lstat(directory);
 const socketPath=join(directory,'gateway.sock');
 if(!info.isDirectory()||info.uid!==process.geteuid?.()||(info.mode&0o7777)!==0o700||
    await realpath(directory)!==directory||Buffer.byteLength(socketPath)>107){
  throw Error('PHP_GATEWAY_DIRECTORY');
 }
 const handle=managedGateway(read,allowForms,allowUploads?directory:undefined);
 const pending=new Set<Promise<void>>();
 let closing=false;
 const server=createServer({
  headersTimeout:5000,requestTimeout:10000,connectionsCheckingInterval:1000,
  keepAliveTimeout:5000,maxHeaderSize:16384,requireHostHeader:true,
 },(req,res)=>{
  if(closing){res.shouldKeepAlive=false;res.writeHead(503,{'Retry-After':'5','Cache-Control':'no-store'});res.end();return;}
  const task=Promise.resolve(handle(req,res)).catch(()=>{res.destroy();});
  pending.add(task);
  void task.then(()=>pending.delete(task));
 });
 server.maxConnections=128;
 server.maxRequestsPerSocket=100;
 server.setTimeout(120000);
 server.on('upgrade',(_,socket)=>socket.destroy());
 server.on('connect',(_,socket)=>socket.destroy());
 server.on('checkContinue',(_,res)=>{res.shouldKeepAlive=false;res.writeHead(417);res.end();});
 server.listen({path:socketPath,backlog:64});
 await once(server,'listening');
 let shutdown:Promise<void>|undefined;
 const close=()=>shutdown??=(async()=>{
  closing=true;
  const closed=new Promise<void>(resolve=>server.close(()=>resolve()));
  // Idle clients cannot hold shutdown open. A disconnected client may
  // still own a PHP lease until its upstream response has been drained.
  server.closeIdleConnections();
  await closed;
  await Promise.all(pending);
 })();
 try{
  await chmod(socketPath,0o600);
  const socket=await lstat(socketPath);
  if(!socket.isSocket()||socket.uid!==info.uid||(socket.mode&0o7777)!==0o600)throw Error('PHP_GATEWAY_SOCKET');
  return {socketPath,close};
 }catch(error){
  await close();
  throw error;
 }
}
