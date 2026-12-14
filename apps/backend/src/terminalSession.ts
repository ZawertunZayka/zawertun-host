import type {Duplex} from 'node:stream';
import type {WebSocket} from 'ws';
import {enforceTerminalProjectAccess} from './terminalAccess.js';

type Terminal={
 start:()=>Promise<Duplex>;
 resize:(size:{w:number;h:number})=>Promise<unknown>;
 audit:()=>Promise<void>;
};
type Hooks={
 authorize:()=>Promise<unknown>;
 prepare:(signal:AbortSignal)=>Promise<Terminal>;
};

// Stream disposal revokes the browser's I/O access. It does not prove that the
// shell exited and must never be used to confirm a Runtime Manager lease.
export async function terminalSession(ws:WebSocket,{authorize,prepare}:Hooks){
 const abort=new AbortController();
 let stream:Duplex|undefined;
 let checkTimer:NodeJS.Timeout|undefined;
 let checking=false;
 const deadline=setTimeout(()=>close(1011),15000).unref();
 const lifetime=setTimeout(()=>close(1000),30*60*1000).unref();
 function dispose(){
  if(abort.signal.aborted)return;
  abort.abort();
  clearInterval(checkTimer);
  clearTimeout(deadline);
  clearTimeout(lifetime);
  stream?.destroy();
 }
 function close(code:number){
  dispose();
  if(ws.readyState===1)ws.close(code);
 }
 function open(){return !abort.signal.aborted&&ws.readyState===1;}
 ws.once('close',dispose);
 ws.on('error',dispose);
 try{
  if(!open()){dispose();return;}
  const terminal=await prepare(abort.signal);
  if(!open())return;
  if(!await enforceTerminalProjectAccess({close},authorize)||!open())return;
  const io=await terminal.start();
  stream=io;
  io.pause();
  io.on('error',()=>close(1011));
  io.once('end',()=>close(1000));
  io.once('close',()=>close(1000));
  if(!open()){io.destroy();return;}
  await terminal.audit();
  if(!open()||!await enforceTerminalProjectAccess({close},authorize)||!open())return;
  clearTimeout(deadline);
  checkTimer=setInterval(async()=>{
   if(!open())return;
   // A hung authorization query must not accumulate promises or grant
   // unbounded access while a revocation is pending.
   if(checking){close(1008);return;}
   checking=true;
   try{await enforceTerminalProjectAccess({close},authorize);}
   finally{checking=false;}
  },5000).unref();
  io.setEncoding('utf8');
  io.on('data',(chunk:string)=>{

   if(!open())return;
   if(ws.bufferedAmount+Buffer.byteLength(chunk)>1024*1024){close(1009);return;}
   ws.send(chunk);
  });
  io.resume();
  let resizing=false;
  let latest:{w:number;h:number}|undefined;
  async function flushSize(){
   if(resizing)return;
   resizing=true;
   try{
    while(open()&&latest){
     const size=latest;
     latest=undefined;
     await terminal.resize(size);
    }
   }catch{close(1011);}
   finally{resizing=false;}
  }
  ws.on('message',data=>{
   if(!open())return;
   const text=data.toString();
   if(Buffer.byteLength(text)>8192){close(1009);return;}
   try{
    const b=JSON.parse(text);
    if(typeof b.input==='string'&&!io.write(b.input)){close(1013);return;}
    if(Number.isInteger(b.cols)&&Number.isInteger(b.rows)){
     latest={w:Math.min(300,Math.max(20,b.cols)),h:Math.min(100,Math.max(5,b.rows))};
     void flushSize();
    }
   }catch{close(1003);}
  });
 }catch{close(1011);}
}
