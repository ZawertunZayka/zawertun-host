import type Docker from 'dockerode';
import {addAbortSignal} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {fail} from './authTokens.js';

export const wordpressInput=z.strictObject({
 login:z.string().regex(/^[a-z][a-z0-9_]{2,31}$/),
 email:z.email().max(100),
 password:z.string().regex(/^[!-~]{14,128}$/),
});

export function checkWordPressRequest(enabled:boolean,runtime:string,mode:string,title:string){
 if(!enabled)throw fail(409,'WORDPRESS_DISABLED');
 if(runtime!=='php'||mode!=='docker')throw fail(400,'WORDPRESS_RUNTIME');
 if(!title.trim()||/[<>\x00-\x1f]/.test(title))throw fail(400,'Invalid input');
}

export function checkWordPressSpace(usage:{available?:number;files_available?:number}|null){
 if(!Number.isSafeInteger(usage?.available)||(usage?.available??0)<200*1024*1024||
    !Number.isSafeInteger(usage?.files_available)||(usage?.files_available??0)<5000)throw fail(409,'WORDPRESS_SPACE');
}

type InstallJob={database:string;password:string;login:string;adminPassword:string;title:string;hostname:string;email:string};

// Docker multiplexes stdout and stderr in non-TTY mode. Accept only the
// bounded success marker on stdout, even when it spans several frames.
function confirmed(data:Buffer){
 let output='';
 for(let i=0;i<data.length;){
  if(data.length-i<8||data.readUInt32BE(i)!==0x01000000)return false;
  const length=data.readUInt32BE(i+4);
  i+=8;
  if(length>data.length-i)return false;
  output+=data.toString('latin1',i,i+length);
  i+=length;
 }
 return output==='ZSTI_WP_OK\n';
}

export async function installWordPress(container:Pick<Docker.Container,'exec'>,job:InstallJob){
 const abortSignal=AbortSignal.timeout(90000);
 try{
  const process=await container.exec({
   Cmd:['php','/usr/local/lib/zsti-install-wordpress.php'],User:'1000:1000',WorkingDir:'/var/www/html',
   AttachStdin:true,AttachStdout:true,AttachStderr:true,Tty:false,abortSignal,
  });
  const stream=addAbortSignal(abortSignal,await process.start({hijack:true,stdin:true,Tty:false,abortSignal}));
  let data=Buffer.alloc(0);
  try{
   // No secrets in Docker metadata, process arguments, files or terminal echo.
   stream.write(JSON.stringify(job)+'\n');
   for await(const bytes of stream){
    if(data.length+bytes.length>512)throw Error();
    data=Buffer.concat([data,bytes]);
   }
  }finally{stream.destroy();}
  for(;;){
   const state=await process.inspect({abortSignal});
   if(state.Running===false){
    if(state.ExitCode!==0||!confirmed(data))throw Error();
    return;
   }
   if(state.Running!==true)throw Error();
   await delay(100,undefined,{signal:abortSignal});
  }
 }catch{
  // Docker errors and PHP output can contain user input or database details.
  throw fail(503,'WORDPRESS_INSTALL_FAILED');
 }
}

// At most one heavy installation may enter the single writer queue. A class
// submitting simultaneously must not leave dozens of secret-bearing jobs there
// after the browser has given up. Regular project operations retain their queue.
export function wordpressAdmission(){
 let occupied=false;
 return async function admit<T,B>(requested:boolean,operation:()=>Promise<T>,busy:()=>B){
  if(!requested)return operation();
  if(occupied)return busy();
  occupied=true;
  try{return await operation();}finally{occupied=false;}
 };
}
