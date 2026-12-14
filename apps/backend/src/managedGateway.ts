import {collectForm,validateForm} from './managedForm.js';
import {browserSession} from './managedSession.js';
import {once} from 'node:events';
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

// Private adapter for PHP reads. Never register on the panel host.
// The server creating this listener must enforce its own connection limits.
export function managedGateway(read:ReturnType<typeof managedHttpReader>,allowForms=false):RequestListener{
 const enter=admission();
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
  if(post){
   const refusal=validateForm(req);
   if(refusal){
    res.shouldKeepAlive=false;
    return error(refusal,'Nie można przyjąć formularza. Sprawdź adres i rozmiar danych.');
   }
  }
  let leave:(()=>void)|undefined;
  try{
   leave=await enter(req.headers.host??'',client.signal);
   client.signal.throwIfAborted();
   const form=post?await collectForm(req,client.signal):undefined;
   const status=await read({form,session:browserSession(req.headers.cookie),host:req.headers.host??'',method:req.method??'',path:req.url??'',signal:client.signal},
    async(_,chunk)=>{
     if(!res.write(chunk))await once(res,'drain',{signal:client.signal});
    },
    (upstream,cookie)=>{
     const code=upstream.statusCode??0;
     // This adapter cannot yet preserve redirects or partial content.
     if(code<200||code>599||code===206||(code>=300&&code<400)||
        upstream.headers['content-encoding'])throw Error('PHP_UNSUPPORTED_RESPONSE');
     res.setHeader('Content-Type',upstream.headers['content-type']??'application/octet-stream');
     if(cookie)res.setHeader('Set-Cookie',cookie);
     res.writeHead(code);
    });
   if(!status||!res.headersSent)return error(502,'Nieprawidłowa odpowiedź projektu.');
   res.end();
  }catch(e){
   if(client.signal.aborted)return;
   if(!req.complete)res.shouldKeepAlive=false;
   if(e instanceof PhpBusy)return error(503,'Serwer jest zajęty. Spróbuj ponownie za chwilę.');
   if(e instanceof Error&&e.message==='PHP_ROUTE_UNAVAILABLE')return error(404,'Projekt jest niedostępny.');
   if(e instanceof Error&&e.message==='RUNTIME_ACTIVITY_UNAVAILABLE')return error(503,'Środowisko PHP jest chwilowo niedostępne.');
   error(502,'Nie udało się pobrać odpowiedzi projektu.');
  }finally{leave?.();}
 };
}
