import {open,statfs,unlink,type FileHandle} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';

import type {IncomingMessage} from 'node:http';

export const maxFormBytes=64*1024;
export const formType='application/x-www-form-urlencoded';

export function validateForm(req:IncomingMessage,multipart=false){
 const {headers,headersDistinct}=req;
 if(headersDistinct.origin?.length!==1||headers.origin!=='https://'+headers.host||
    (headers['sec-fetch-site']!==undefined&&headers['sec-fetch-site']!=='same-origin'))return 403;
 if(headersDistinct['content-type']?.length!==1||(!multipart&&headers['content-type']?.toLowerCase()!==formType)||
    headers['content-encoding']!==undefined)return 415;
 const length=headers['content-length'];
 if(!length||! /^(0|[1-9][0-9]*)$/.test(length))return 411;
 if(multipart&&length==='0')return 400;
 if(Number(length)>(multipart?maxUpload:maxFormBytes))return 413;
}

// Only small forms with a known length. Hold no runtime lease during upload.
// Consume a single bounded buffer and never replay a dispatched POST.
export async function collectForm(req:IncomingMessage,signal:AbortSignal){
 const length=Number(req.headers['content-length']);
 if(!Number.isSafeInteger(length)||length<0||length>maxFormBytes)throw Error('PHP_FORM_INVALID');
 const body=Buffer.alloc(length);
 let offset=0;
 const stop=()=>req.destroy();
 signal.throwIfAborted();
 signal.addEventListener('abort',stop,{once:true});
 const timer=setTimeout(stop,5000);
 try{
  for await(const chunk of req){
   if(offset+chunk.length>length)throw Error('PHP_FORM_INVALID');
   offset+=chunk.copy(body,offset);
  }
  if(!req.complete||offset!==length)throw Error('PHP_FORM_INVALID');
  return body;
 }finally{
  clearTimeout(timer);
  signal.removeEventListener('abort',stop);
 }
}

// Stage multipart requests on the service's private filesystem. PHP owns
// parsing. Neither filenames nor multipart fields are used as local paths.
export const multipartType=/^multipart\/form-data; boundary=[A-Za-z0-9'._+-]{1,70}$/i;
export const maxUpload=20*1024*1024;
export type Upload={file:FileHandle;length:number;type:string};
export class UploadBusy extends Error{}

export async function spoolForm(req:IncomingMessage,signal:AbortSignal,directory:string):Promise<Upload>{
 const length=Number(req.headers['content-length']);
 const type=req.headers['content-type']??'';
 if(!Number.isSafeInteger(length)||length<1||length>maxUpload||!multipartType.test(type))throw Error('PHP_FORM_INVALID');
 signal.throwIfAborted();
 const volume=await statfs(directory);
 if(volume.bavail*volume.bsize<128*1024*1024+2*maxUpload)throw new UploadBusy();
 const path=join(directory,'.upload-'+randomUUID());
 const file=await open(path,'wx+',0o600);
 try{
  // No payload is written until the directory entry has been removed.
  await unlink(path);
  const stop=()=>req.destroy();
  signal.throwIfAborted();
  signal.addEventListener('abort',stop,{once:true});
  const timer=setTimeout(stop,10000);
  try{
   let size=0;
   for await(const chunk of req){
    size+=chunk.length;
    if(size>length)throw Error('PHP_FORM_INVALID');
    await file.writeFile(chunk);
   }
   if(!req.complete||size!==length)throw Error('PHP_FORM_INVALID');
   return {file,type,length};
  }finally{
   clearTimeout(timer);
   signal.removeEventListener('abort',stop);
  }
 }catch(error){
  await file.close();
  throw error;
 }
}
