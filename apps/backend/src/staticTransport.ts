import http from 'node:http';
import {readStorageMode} from './storageMode.js';
import {selectStaticHeaders,type StaticFileTransport} from './staticDelivery.js';

export type StaticDeliveryMode='python'|'rust';
export const pythonStaticSocket='/run/zawertun-storage/storage.sock';
export const rustStaticSocket='/run/zawertun-static/static.sock';

export function readStaticDeliveryMode(env:NodeJS.ProcessEnv):StaticDeliveryMode{
 const value=env.STATIC_DELIVERY_BACKEND??'python';
 if(value!=='python'&&value!=='rust')throw new Error('Invalid STATIC_DELIVERY_BACKEND');
 if(value==='rust'&&readStorageMode(env.STORAGE_MODE??'project')==='account')throw new Error('Rust static delivery requires shared binding attestation before account mode');
 return value;
}

/** Only the host administrator selects the fixed socket; no request controls it. */
export function createStaticFileTransport(mode:StaticDeliveryMode,{pythonSocket=pythonStaticSocket,rustSocket=rustStaticSocket,timeoutMs=30000}={}):StaticFileTransport{
 const socketPath=mode==='rust'?rustSocket:pythonSocket;
 return (id,path,method,headers={})=>new Promise((resolve,reject)=>{
  if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)||
    !path.startsWith(`/public/${id}/`)||!['GET','HEAD'].includes(method)){
   reject(new Error('Invalid static transport request'));return;
  }
  const request=http.request({socketPath,path,method,headers:selectStaticHeaders(headers),timeout:timeoutMs},response=>{
   if(!response.statusCode){response.destroy();reject(new Error('Storage response missing status'));return;}
   resolve({statusCode:response.statusCode,headers:response.headers,body:response});
  });
  request.on('error',reject);
  request.on('timeout',()=>request.destroy(new Error('Storage timeout')));
  request.end();
 });
}

/** Probe only the dedicated reader; never expose or accept a caller-selected URL. */
export function checkRustStaticService({socketPath=rustStaticSocket,timeoutMs=2000}={}):Promise<void>{
 return new Promise((resolve,reject)=>{
  const request=http.get({socketPath,path:'/_health',timeout:timeoutMs},response=>{
   let size=0,body='';
   response.setEncoding('utf8');
   response.on('data',(chunk:string)=>{size+=Buffer.byteLength(chunk);if(size>128){response.destroy(new Error('Invalid static health response'));return;}body+=chunk;});
   response.on('error',reject);
   response.on('aborted',()=>reject(new Error('Static health response interrupted')));
   response.on('end',()=>{if(response.statusCode===200&&body==='{"status":"ok"}')resolve();else reject(new Error('Static reader unavailable'));});
  });
  request.on('error',reject);
  request.on('timeout',()=>request.destroy(new Error('Static health timeout')));
 });
}
