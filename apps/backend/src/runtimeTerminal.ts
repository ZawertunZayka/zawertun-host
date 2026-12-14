import {createConnection} from 'node:net';
import {Duplex} from 'node:stream';
import {once} from 'node:events';

// Internal transport only. The caller verifies the private socket and obtains
// the three canonical IDs from the authorized target and reservation response.
export async function connectTerminal(path:string,ids:[string,string,string],signal:AbortSignal){
 signal.throwIfAborted();
 const socket=createConnection({path,signal});
 try{
  const deadline=AbortSignal.timeout(10000);
  await once(socket,'connect',{signal:deadline});
  const header=Buffer.from(ids.join('').replaceAll('-',''),'hex');
  if(header.length!==48)throw Error('Invalid terminal identity');
  socket.write(header);
  const first=await new Promise<Buffer>((resolve,reject)=>{
   function rejectClosed(){reject(Error('Terminal closed during setup'));}
   socket.setTimeout(10000,()=>socket.destroy());
   socket.once('close',rejectClosed);
   socket.once('error',rejectClosed);
   socket.once('end',rejectClosed);
   socket.once('data',data=>{
    socket.pause();
    socket.setTimeout(0);
    socket.off('close',rejectClosed);
    socket.off('error',rejectClosed);
    socket.off('end',rejectClosed);
    resolve(data);
   });
  });
  if(first[0]!==1)throw Error('Terminal refused');
  const io=new Duplex({
   read(){socket.resume();},
   write(chunk:Buffer,_encoding,done){
    if(!chunk.length){done();return;}
    if(chunk.length>8192){done(Error('Terminal input too large'));return;}
    const bytes=Buffer.allocUnsafe(chunk.length+2);
    bytes.writeUInt16BE(chunk.length);
    chunk.copy(bytes,2);
    socket.write(bytes,done);
   },
   destroy(error,done){socket.destroy();done(error);},
  });
  // An early socket error must not escape while the session awaits start.
  io.on('error',()=>{});
  if(first.length>1)io.push(first.subarray(1));
  socket.on('data',data=>{if(!io.push(data))socket.pause();});
  socket.on('end',()=>io.push(null));
  socket.on('error',()=>io.destroy(Error('Terminal transport interrupted')));
  socket.on('close',()=>{if(!socket.readableEnded)io.destroy();});
  function resize({w,h}:{w:number;h:number}){
   return new Promise<void>((resolve,reject)=>{
    const bytes=Buffer.alloc(6);
    bytes.writeUInt16BE(w,2);
    bytes.writeUInt16BE(h,4);
    socket.write(bytes,error=>error?reject(error):resolve());
   });
  }
  return {io,resize};
 }catch{
  socket.destroy();
  throw Error('RUNTIME_TERMINAL_UNCONFIRMED');
 }
}
