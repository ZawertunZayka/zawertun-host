import http from 'node:http';

const maximumResponse=32*1024*1024;
export function storage(body:object,{socketPath='/run/zawertun-storage/storage.sock'}={}):Promise<any>{
 return new Promise((resolve,reject)=>{
  const data=JSON.stringify(body);
  const request=http.request({socketPath,path:'/',method:'POST',headers:{
   'Content-Type':'application/json','Content-Length':Buffer.byteLength(data),
  },timeout:60000},response=>{
   const abort=(error:Error)=>{response.destroy();request.destroy();reject(error);};
   if(response.statusCode===503){
    abort(Object.assign(new Error('Storage is busy'),{statusCode:503}));return;
   }
   if(Number(response.headers['content-length'])>maximumResponse){
    abort(new Error('Storage response limit exceeded'));return;
   }
   // Keep UTF-8 code points intact when they span Unix socket chunks.
   response.setEncoding('utf8');
   let raw='',bytes=0;
   response.on('data',(chunk:string)=>{
    bytes+=Buffer.byteLength(chunk);
    if(bytes>maximumResponse){abort(new Error('Storage response limit exceeded'));return;}
    raw+=chunk;
   });
   response.on('error',reject);
   response.on('aborted',()=>reject(new Error('Storage response interrupted')));
   response.on('end',()=>{
    try{
     const result=JSON.parse(raw);raw='';
     if(response.statusCode===200)resolve(result);
     else reject(Object.assign(new Error(result.error),{statusCode:400}));
    }catch{reject(new Error('Invalid storage response'));}
   });
  });
  request.on('error',reject);
  request.on('timeout',()=>request.destroy(new Error('Storage timeout')));
  request.end(data);
 });
}
