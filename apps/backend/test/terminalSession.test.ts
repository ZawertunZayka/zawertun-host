import {test} from 'node:test';
import {EventEmitter,once} from 'node:events';
import {PassThrough} from 'node:stream';
import {setImmediate as tick} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {WebSocket} from 'ws';
import {terminalSession} from '../src/terminalSession.js';

class Socket extends EventEmitter{
 readyState=1;
 bufferedAmount=0;
 output:string[]=[];
 code=0;
 send(text:string){this.output.push(text);}
 close(code:number){this.code=code;this.readyState=2;this.emit('close');}
}
function fixture(){
 const socket=new Socket(),io=new PassThrough();
 const ws=socket as unknown as WebSocket;
 const operations:string[]=[];
 const terminal={
  async start(){operations.push('start');return io;},
  async audit(){operations.push('audit');},
  async resize(size:{w:number;h:number}){operations.push(JSON.stringify(size));},
 };
 return {socket,io,operations,terminal,ws};
}
const allow=async()=>{};

test('a disconnect before prepare finishes never starts a shell',async()=>{
 const {ws,socket,operations,terminal}=fixture();
 const task=terminalSession(ws,{authorize:allow,prepare:async signal=>{
  await tick();assert.ok(signal.aborted);return terminal;
 }});
 socket.close(1000);
 await task;
 assert.deepEqual(operations,[]);
});

test('a late Docker stream is destroyed when the client has gone',async()=>{
 const {ws,socket,terminal,io,operations}=fixture();
 await terminalSession(ws,{authorize:allow,prepare:async()=>({...terminal,start:async()=>{
  socket.close(1000);return io;
 }})});
 assert.ok(io.destroyed);
 assert.deepEqual(operations,[]);
});

test('revocation while starting prevents both terminal input and output',async()=>{
 const {ws,socket,terminal,io}=fixture();
 let checks=0;
 await terminalSession(ws,{prepare:async()=>terminal,authorize:async()=>{
  if(++checks===2)throw Error('revoked');
 }});
 assert.equal(socket.code,1008);
 assert.ok(io.destroyed);
 assert.equal(socket.listenerCount('message'),0);
 assert.deepEqual(socket.output,[]);
});

test('authorization delays cannot queue unlimited rechecks',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 const {ws,socket,terminal,io}=fixture();
 let checks=0;
 await terminalSession(ws,{prepare:async()=>terminal,authorize:async()=>{
  if(++checks===3)await new Promise(()=>{});
 }});
 t.mock.timers.tick(10000);
 assert.equal(checks,3);
 assert.equal(socket.code,1008);
 assert.ok(io.destroyed);
});

test('audited session clamps resize, limits bytes and disposes its stream immediately',async()=>{
 const {ws,socket,terminal,io,operations}=fixture();
 await terminalSession(ws,{prepare:async()=>terminal,authorize:allow});
 socket.emit('message',JSON.stringify({input:'hello',cols:1000,rows:0}));
 assert.deepEqual(operations,['start','audit','{"w":300,"h":5}']);
 assert.deepEqual(socket.output,['hello']);
 socket.emit('message',JSON.stringify({input:'ą'.repeat(5000)}));
 assert.equal(socket.code,1009);
 assert.ok(io.destroyed);
});

test('failed audit does not enable user input',async()=>{
 const {ws,socket,terminal,io}=fixture();
 await terminalSession(ws,{authorize:allow,prepare:async()=>({...terminal,audit:async()=>{throw Error('failed');}})});
 assert.equal(socket.code,1011);
 assert.ok(io.destroyed);
 assert.equal(socket.listenerCount('message'),0);
});

test('Fastify WebSocket transports split Polish characters and cleans up on disconnect',{timeout:5000},async t=>{
 const {default:Fastify}=await import('fastify');
 const {default:websocket}=await import('@fastify/websocket');
 const app=Fastify();
 await app.register(websocket,{options:{maxPayload:16384}});
 const {io,terminal}=fixture();
 let ready:Promise<void>|undefined;
 app.get('/terminal',{websocket:true},ws=>{
  ready=terminalSession(ws,{authorize:allow,prepare:async()=>terminal});
 });
 const origin=await app.listen({port:0,host:'127.0.0.1'});
 const ws=new WebSocket(origin.replace('http:','ws:')+'/terminal');
 t.after(async()=>{ws.terminate();await app.close();});
 await once(ws,'open');
 assert.ok(ready);
 await ready;
 const response=once(ws,'message');
 const letter=Buffer.from('Ł');
 io.write(letter.subarray(0,1));
 io.write(letter.subarray(1));
 assert.equal((await response)[0].toString(),'Ł');
 const closed=once(io,'close');
 ws.close();
 await closed;
 assert.ok(io.destroyed);
});

test('slow resize operations coalesce and cannot accumulate an unbounded queue',async()=>{
 const {ws,socket,terminal}=fixture();
 const widths:number[]=[];
 await terminalSession(ws,{authorize:allow,prepare:async()=>({...terminal,resize:async({w})=>{
  widths.push(w);await tick();
 }})});
 for(let cols=30;cols<200;cols++)socket.emit('message',JSON.stringify({cols,rows:30}));
 assert.deepEqual(widths,[30]);
 await tick();
 assert.deepEqual(widths,[30,199]);
 socket.close(1000);
});
