import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer,type Socket} from 'node:net';
import {connectTerminal} from '../src/runtimeTerminal.js';

const ids:[string,string,string]=[randomUUID(),randomUUID(),randomUUID()];
async function pair(handler:(peer:Socket)=>void,run:(path:string)=>Promise<void>){
 const directory=await mkdtemp('/tmp/zh-tty-');
 const path=directory+'/terminal.sock';
 const server=createServer(handler);
 try{
  server.listen(path);
  await once(server,'listening');
  await run(path);
 }finally{
  server.close();
  await rm(directory,{force:true,recursive:true});
 }
}

test('terminal preserves bytes bundled with ACK and frames multibyte input and resize',{timeout:3000},async()=>{
 const expected=Buffer.from(ids.join('').replaceAll('-',''),'hex');
 const got:Buffer[]=[];
 let finish!:()=>void;
 const done=new Promise<void>(resolve=>{finish=resolve;});
 await pair(peer=>{
  peer.on('data',chunk=>{
   got.push(chunk);
   const length=Buffer.concat(got).length;
   if(length===48)peer.write(Buffer.from([1,0,1,2,255]));
   if(length===58)finish();
  });
 },async path=>{
  const abort=new AbortController();
  const {io,resize}=await connectTerminal(path,ids,abort.signal);
  const [bytes]=await once(io,'data');
  assert.deepEqual(bytes,Buffer.from([0,1,2,255]));
  io.write('Ł');
  await resize({w:80,h:24});
  await done;
  assert.deepEqual(Buffer.concat(got),Buffer.concat([expected,Buffer.from([0,2,197,129,0,0,0,80,0,24])]));
  const closed=new Promise(resolve=>io.once('close',resolve));
  abort.abort();
  await closed;
 });
});
test('refused and prematurely closed connections never yield interactive access',{timeout:3000},async()=>{
 for(const data of [Buffer.alloc(0),Buffer.from([0])]){
  await pair(peer=>peer.once('data',()=>peer.end(data)),async path=>{
   await assert.rejects(connectTerminal(path,ids,new AbortController().signal),/UNCONFIRMED/);
  });
 }
});
