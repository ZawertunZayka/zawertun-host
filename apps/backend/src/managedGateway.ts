import {collectForm,validateForm,multipartType,spoolForm,UploadBusy,type Upload} from './managedForm.js';
import {browserSession} from './managedSession.js';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import type {RequestListener} from 'node:http';
import {managedHttpReader,PhpBusy} from './managedHttp.js';

// Keep a short FIFO in front of SQL. A waiting request owns no PHP lease.
function admission(){
 let running=0;
 const queue=new Set<()=>void>();
 const hosts=new Map<string,number>();
 const leave=()=>{
  const next=queue.values().next().value;
  if(next)next();
  else running--;
 };
 return async (host:string,signal:AbortSignal)=>{
  if(running<32){running++;return leave;}
  if(queue.size>=68||(hosts.get(host)??0)>=4)throw new PhpBusy();
  signal.throwIfAborted();
  await new Promise<void>((resolve,reject)=>{
   const remove=()=>{
    clearTimeout(timer);
    signal.removeEventListener('abort',cancel);
    queue.delete(start);
    const n=hosts.get(host)!;
    if(n===1)hosts.delete(host);
    else hosts.set(host,n-1);
   };
   const start=()=>{remove();resolve();};
   const cancel=()=>{remove();reject(new PhpBusy());};
   const timer=setTimeout(cancel,1000);
   signal.addEventListener('abort',cancel,{once:true});
   hosts.set(host,(hosts.get(host)??0)+1);
   queue.add(start);
  });
  return leave;
 };
}

// Resolve relative to the validated school host only. Emit an absolute
// HTTPS URL so a normalized path beginning with // cannot change authority.
function redirect(code:number,post:boolean,host:string,path:string,locations?:string[]){
 const raw=locations?.[0];
 if(![301,302,303,307,308].includes(code)||locations?.length!==1||
    !raw||raw.length>8192||!/^[!-~]+$/.test(raw)||raw.includes('\\')||raw.startsWith('//')||
    (post&&code!==302&&code!==303))throw Error('PHP_UNSUPPORTED_REDIRECT');
 const origin='https://'+host;
 const target=new URL(raw,origin+path);
 if(target.origin!==origin||target.protocol!=='https:'||target.username||target.password||
    target.pathname.startsWith('//')||target.href.length>8192)throw Error('PHP_UNSUPPORTED_REDIRECT');
 return target.href;
}

// Private adapter for PHP reads. Never register on the panel host.
// The server creating this listener must enforce its own connection limits.
export function managedGateway(read:ReturnType<typeof managedHttpReader>,allowForms=false,uploadDir?:string):RequestListener{
 const enter=admission();
 let uploads=0;
 return async (req,res)=>{
  const client=new AbortController();
  res.once('close',()=>client.abort());
  res.on('error',()=>client.abort());
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  const error=(status:number,text:string)=>{
   if(res.destroyed||res.writableEnded)return;
   if(res.headersSent){res.destroy();return;}
   res.setHeader('Content-Type','text/plain; charset=utf-8');
   if(status===503)res.setHeader('Retry-After','5');
   res.writeHead(status);
   res.end(text);
  };
  const post=allowForms&&req.method==='POST';
  if(req.method!=='GET'&&req.method!=='HEAD'&&!post){
   res.setHeader('Allow',allowForms?'GET, HEAD, POST':'GET, HEAD');
   res.shouldKeepAlive=false;
   return error(405,'Niedozwolona metoda.');
  }
  if(req.headers['transfer-encoding']!==undefined||
     (!post&&(req.headers['content-length']??'0')!=='0')||req.headersDistinct.host?.length!==1){
   res.shouldKeepAlive=false;
   return error(400,'Nieprawidłowe żądanie.');
  }
  const multipart=post&&!!uploadDir&&multipartType.test(req.headers['content-type']??'');
  if(post){
   const refusal=validateForm(req,multipart);
   if(refusal){
    res.shouldKeepAlive=false;
    return error(refusal,'Nie można przyjąć formularza. Sprawdź adres i rozmiar danych.');
   }
  }
  // Caddy waits 50s for headers. Budget 12s for admission, upload, wake
  // and authorization, 30s for PHP and 5s for lease completion. Never race
  // the reader promise: shutdown and queue limits must cover late results.
  const startupMs=12000;
  const deadline=performance.now()+startupMs;
  const expire=()=>{
   if(client.signal.aborted)return;
   if(!req.complete)res.shouldKeepAlive=false;
   error(503,'Uruchomienie projektu trwa zbyt długo. Spróbuj ponownie za chwilę.');
   client.abort();
  };
  const timer=setTimeout(expire,startupMs);
  const beforeDispatch=()=>{
   clearTimeout(timer);
   // A busy event loop can run the final lookup continuation before timers.
   if(performance.now()>=deadline)expire();
  };
  let upload:Upload|undefined;
  let reserved=false;
  let leave:(()=>void)|undefined;
  try{
   leave=await enter(req.headers.host??'',client.signal);
   client.signal.throwIfAborted();
   const form=post?async()=>{
    if(!multipart)return collectForm(req,client.signal);
    if(uploads>=2)throw new UploadBusy();
    uploads++;
    reserved=true;
    upload=await spoolForm(req,client.signal,uploadDir!);
    return upload;
   }:undefined;
   const reading=read({beforeDispatch,form,session:browserSession(req.headers.cookie),host:req.headers.host??'',method:req.method??'',path:req.url??'',signal:client.signal},
    async(_,chunk)=>{
     if(!res.write(chunk))await once(res,'drain',{signal:client.signal});
    },
    (upstream,cookie)=>{
     const code=upstream.statusCode??0;
     if(code<200||code>599||code===206||upstream.headers['content-encoding'])throw Error('PHP_UNSUPPORTED_RESPONSE');
     const location=code>=300&&code<400
      ?redirect(code,post,req.headers.host!,req.url!,upstream.headersDistinct.location):undefined;
     res.setHeader('Content-Type',upstream.headers['content-type']??'application/octet-stream');
     if(cookie)res.setHeader('Set-Cookie',cookie);
     if(location)res.setHeader('Location',location);
     // A form always transitions to GET. Never resend its body on redirect.
     res.writeHead(location&&post?303:code);
    });
   // Do not complete the HTTP response while the upload still occupies
   // a slot. The next request can arrive as soon as the client sees EOF.
   const status=await (multipart?reading.finally(async()=>{
    if(!reserved)return;
    try{await upload?.file.close();}
    finally{uploads--;}
   }):reading);
   if(!status||!res.headersSent)return error(502,'Nieprawidłowa odpowiedź projektu.');
   res.end();
  }catch(e){
   if(client.signal.aborted)return;
   if(!req.complete)res.shouldKeepAlive=false;
   if(e instanceof PhpBusy||e instanceof UploadBusy)return error(503,'Serwer jest zajęty. Spróbuj ponownie za chwilę.');
   if(e instanceof Error&&e.message==='PHP_ROUTE_UNAVAILABLE')return error(404,'Projekt jest niedostępny.');
   if(e instanceof Error&&e.message==='RUNTIME_ACTIVITY_UNAVAILABLE')return error(503,'Środowisko PHP jest chwilowo niedostępne.');
   error(502,'Nie udało się pobrać odpowiedzi projektu.');
  }finally{
   clearTimeout(timer);
   leave?.();
  }
 };
}
