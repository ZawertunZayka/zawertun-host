import type {IncomingMessage} from 'node:http';

export const maxFormBytes=64*1024;
export const formType='application/x-www-form-urlencoded';

export function validateForm(req:IncomingMessage){
 const {headers,headersDistinct}=req;
 if(headersDistinct.origin?.length!==1||headers.origin!=='https://'+headers.host||
    (headers['sec-fetch-site']!==undefined&&headers['sec-fetch-site']!=='same-origin'))return 403;
 if(headersDistinct['content-type']?.length!==1||headers['content-type']?.toLowerCase()!==formType||
    headers['content-encoding']!==undefined)return 415;
 const length=headers['content-length'];
 if(!length||! /^(0|[1-9][0-9]*)$/.test(length))return 411;
 if(Number(length)>maxFormBytes)return 413;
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
