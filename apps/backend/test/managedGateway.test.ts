import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer,request,type RequestListener} from 'node:http';
import {createConnection} from 'node:net';
import {managedHttpReader,PhpBusy} from '../src/managedHttp.js';
import {managedGateway} from '../src/managedGateway.js';

async function listen(t:TestContext,listener:RequestListener){
 const server=createServer(listener);
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const a=server.address();
 assert.ok(a&&typeof a!=='string');
 return a.port;
}
function call(port:number,path='/',method='GET',host='a.example.test'){
 return new Promise<{status:number|undefined;headers:import('node:http').IncomingHttpHeaders;body:string}>((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port,path,method,headers:{Host:host,Cookie:'panel=private',Authorization:'private'}},res=>{
   let body='';
   res.on('data',chunk=>{body+=chunk;});
   res.on('error',reject);
   res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body}));
  });
  req.on('error',reject);
  req.end();
 });
}

test('anonymous gateway streams GET and empty HEAD, refuses unsafe responses and drains leases',async t=>{
 let done=0;
 const php=await listen(t,(req,res)=>{
  assert.equal(req.headers.host,'a.example.test');
  assert.equal(req.headers.cookie,undefined);
  assert.equal(req.headers.authorization,undefined);
  res.setHeader('X-Private','secret');
  res.setHeader('Content-Type','text/plain');
  if(req.url==='/redirect'){res.writeHead(302,{Location:'https://example.test/'});}
  if(req.url==='/session')res.setHeader('Set-Cookie','a=b');
  if(req.url==='/empty'){res.writeHead(204);res.end();return;}
  res.write('abc');res.end('def');
 });
 const port=await listen(t,managedGateway(managedHttpReader({
  resolve:async host=>host==='a.example.test'?{host,owner:'o',project:'p',epoch:'e',revision:'r',
   container:'a'.repeat(64),runtime:'php',mode:'docker',status:'running',eligible:true}:null,
  acquire:async()=>({async confirmFinished(){done++;}}),
  connect:async()=>{const s=createConnection(php,'127.0.0.1');await once(s,'connect');return s;},
 })));
 const get=await call(port);
 assert.equal(get.body,'abcdef');
 assert.equal(get.headers['cache-control'],'private, no-store');
 assert.equal(get.headers['x-private'],undefined);
 const head=await call(port,'/','HEAD');
 assert.equal(head.status,200);
 assert.equal(head.body,'');
 assert.equal(head.headers['content-type'],'text/plain');
 assert.equal((await call(port,'/empty')).status,204);
 for(const path of ['/redirect','/session']){
  const result=await call(port,path);
  assert.equal(result.status,502);
  assert.equal(result.headers.location,undefined);
  assert.equal(result.headers['set-cookie'],undefined);
 }
 assert.equal((await call(port,'/','POST')).status,405);
 assert.equal((await call(port,'/','GET','missing.example.test')).status,404);
 assert.equal(done,5);
});

test('busy gateway responds with a bounded retry delay',async t=>{
 const port=await listen(t,managedGateway(async()=>{throw new PhpBusy();}));
 const result=await call(port);
 assert.equal(result.status,503);
 assert.equal(result.headers['retry-after'],'5');
 assert.match(result.body,/Serwer jest zajęty/);
});

test('saturated gateway bounds waits per host and expires without reaching SQL',{timeout:6000},async t=>{
 let release!:()=>void,full!:()=>void;
 const wait=new Promise<void>(resolve=>{release=resolve;});
 const ready=new Promise<void>(resolve=>{full=resolve;});
 let reads=0;
 const port=await listen(t,managedGateway(async()=>{
  if(++reads===32)full();
  await wait;
  throw Error('PHP_ROUTE_UNAVAILABLE');
 }));
 const occupied=Array.from({length:32},(_,i)=>call(port,'/','GET','p'+i+'.example.test'));
 try{
  await ready;
  const results=await Promise.all(Array.from({length:5},()=>call(port)));
  assert.equal(reads,32);
  for(const result of results){
   assert.equal(result.status,503);
   assert.equal(result.headers['retry-after'],'5');
  }
 }finally{
  release();
  await Promise.all(occupied);
 }
 assert.equal((await call(port)).status,404);
 assert.equal(reads,33);
});

test('forms require exact origin and bounded length before admission, with no request replay',async t=>{
 let admissions=0,dispatches=0,finished=0;
 const host='a.example.test';
 const body='imie=Jan&tekst=za%C5%BC%C3%B3%C5%82%C4%87';
 const php=await listen(t,async(req,res)=>{
  dispatches++;
  assert.equal(req.method,'POST');
  assert.equal(req.headers.origin,'https://'+host);
  assert.equal(req.headers.cookie,undefined);
  assert.equal(req.headers.authorization,undefined);
  assert.equal(req.headers['content-type'],'application/x-www-form-urlencoded');
  let received='';
  for await(const part of req)received+=part;
  assert.equal(received,body);
  if(req.url==='/drop')return req.socket.destroy();
  res.end('received');
 });
 const port=await listen(t,managedGateway(managedHttpReader({
  resolve:async name=>({host:name,owner:'o',project:'p',epoch:'e',revision:'r',
   container:'a'.repeat(64),runtime:'php',mode:'docker',status:'running',eligible:true}),
  acquire:async()=>{admissions++;return {async confirmFinished(){finished++;}};},
  connect:async()=>{const s=createConnection(php,'127.0.0.1');await once(s,'connect');return s;},
 }),true));
 const submit=(changes:Record<string,string>={},path='/')=>new Promise<number|undefined>((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port,path,method:'POST',agent:false,headers:{
   Host:host,Origin:'https://'+host,'Content-Type':'application/x-www-form-urlencoded',
   'Content-Length':String(body.length),Cookie:'__Host-zh=ignored',Authorization:'ignored',...changes,
  }},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
  req.on('error',reject);req.end(body);
 });
 assert.equal(await submit({Origin:'https://b.example.test'}),403);
 assert.equal(await submit({Origin:'null'}),403);
 assert.equal(await submit({'Sec-Fetch-Site':'same-site'}),403);
 assert.equal(await submit({'Content-Type':'text/plain'}),415);
 assert.equal(await submit({'Content-Length':'65537'}),413);
 assert.equal(admissions,0);
 assert.equal(await submit(),200);
 assert.equal(await submit({},'/drop'),502);
 assert.deepEqual([admissions,dispatches,finished],[2,2,1]);
});

test('redirects are confined to the same HTTPS project and never followed upstream',async t=>{
 let requests=0,finished=0;
 const host='a.example.test';
 let location:string|string[]='../thanks?ok=1#result';
 let status=302;
 const php=await listen(t,(req,res)=>{
  requests++;
  req.resume();
  res.writeHead(status,{Location:location,'Set-Cookie':'PHPSESSID=abcdefghijklmnopqrstuvwx; path=/'});
  res.end();
 });
 const port=await listen(t,managedGateway(managedHttpReader({
  resolve:async name=>({host:name,owner:'o',project:'p',epoch:'e',revision:'r',
   container:'a'.repeat(64),runtime:'php',mode:'docker',status:'running',eligible:true}),
  acquire:async()=>({async confirmFinished(){finished++;}}),
  connect:async()=>{const s=createConnection(php,'127.0.0.1');await once(s,'connect');return s;},
 }),true));
 const result=await call(port,'/school/form');
 assert.equal(result.status,302);
 assert.equal(result.headers.location,'https://a.example.test/thanks?ok=1#result');
 assert.ok(result.headers['set-cookie']?.[0].startsWith('__Host-zh-php='));
 const post=()=>new Promise<number|undefined>((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port,path:'/submit',method:'POST',headers:{
   Host:host,Origin:'https://'+host,'Content-Type':'application/x-www-form-urlencoded','Content-Length':'3',
  }},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
  req.on('error',reject);req.end('x=1');
 });
 assert.equal(await post(),303);
 status=307;
 assert.equal(await post(),502);
 const invalid=['https://b.example.test/path','http://a.example.test/','//b.example.test','/..//foreign',
  'https://user@a.example.test/', 'https://a.example.test:8443/', 'javascript:void(0)', '/\\other', ['/one','/two']];
 for(location of invalid){
  const refused=await call(port);
  assert.equal(refused.status,502);
  assert.equal(refused.headers.location,undefined);
  assert.equal(refused.headers['set-cookie'],undefined);
 }
 assert.equal(requests,invalid.length+3);
 assert.equal(finished,requests);
});

test('multipart uses an unlinked file, bounds body size and releases both slots',{timeout:8000},async t=>{
 const {mkdtemp,readdir,rmdir}=await import('node:fs/promises');
 const directory=await mkdtemp('/tmp/zh-multipart-');
 t.after(()=>rmdir(directory));
 const host='a.example.test';
 const type='multipart/form-data; boundary=ZSTI1234';
 const body=Buffer.concat([Buffer.from('--ZSTI1234\r\nContent-Disposition: form-data; name="file"; filename="file.txt"\r\n\r\n'),
  Buffer.alloc(256*1024,65),Buffer.from('\r\n--ZSTI1234--\r\n')]);
 let active=0,release!:()=>void,ready!:()=>void;
 const wait=new Promise<void>(r=>{release=r;});
 const full=new Promise<void>(r=>{ready=r;});
 const php=await listen(t,async(req,res)=>{
  assert.equal(req.headers['content-type'],type);
  const chunks=[];
  for await(const chunk of req)chunks.push(chunk);
  assert.ok(Buffer.concat(chunks).equals(body));
  if(++active===2)ready();
  await wait;
  res.end('ok');
 });
 const port=await listen(t,managedGateway(managedHttpReader({
  resolve:async name=>({host:name,owner:'o',project:'p',epoch:'e',revision:'r',
   container:'a'.repeat(64),runtime:'php',mode:'docker',status:'running',eligible:true}),
  acquire:async()=>({async confirmFinished(){}}),
  connect:async()=>{const s=createConnection(php,'127.0.0.1');await once(s,'connect');return s;},
 }),true,directory));
 const submit=(length=body.length,contentType=type)=>new Promise<number|undefined>((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port,path:'/submit',method:'POST',agent:false,headers:{
   Host:host,Origin:'https://'+host,'Content-Type':contentType,'Content-Length':length,
  }},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
  req.on('error',reject);req.end(body);
 });
 assert.equal(await submit(20*1024*1024+1),413);
 assert.equal(await submit(body.length,'multipart/form-data; boundary='),415);
 const pair=Promise.all([submit(),submit()]);
 try{
  await full;
  assert.deepEqual(await readdir(directory),[]);
  assert.equal(await submit(),503);
 }finally{release();}
 assert.deepEqual(await pair,[200,200]);
 assert.equal(await submit(),200);
 assert.equal(active,3);
});

test('multipart response waits for the private descriptor to close',async t=>{
 const {mkdtemp,rmdir}=await import('node:fs/promises');
 const directory=await mkdtemp('/tmp/zh-multipart-');
 t.after(()=>rmdir(directory));
 let closed=false;
 const port=await listen(t,managedGateway(async({form},_sink,headers)=>{
  const upload=await form!();
  assert.ok(!Buffer.isBuffer(upload));
  const close=upload.file.close.bind(upload.file);
  upload.file.close=async()=>{
   await new Promise(resolve=>setTimeout(resolve,50));
   await close();
   closed=true;
  };
  headers!({statusCode:200,headers:{}} as import('node:http').IncomingMessage);
  return 200;
 },true,directory));
 await new Promise<void>((resolve,reject)=>{
  const req=request({host:'127.0.0.1',port,method:'POST',agent:false,headers:{
   Host:'a.example.test',Origin:'https://a.example.test',
   'Content-Type':'multipart/form-data; boundary=ZSTI1234','Content-Length':14
  }},res=>{
   res.resume();
   res.on('end',()=>res.statusCode===200?resolve():reject(Error(String(res.statusCode))));
  });
  req.on('error',reject);req.end('--ZSTI1234--\r\n');
 });
 assert.equal(closed,true);
});

test('timeout during final authorization sends no form bytes to PHP',{timeout:5000},async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let release!:()=>void,started!:()=>void,done!:()=>void;
 const wait=new Promise<void>(r=>{release=r;});
 const ready=new Promise<void>(r=>{started=r;});
 const released=new Promise<void>(r=>{done=r;});
 let lookups=0,finished=0;
 let upstream!:import('node:net').Socket;
 const php=await listen(t,()=>assert.fail('expired POST reached PHP'));
 const port=await listen(t,managedGateway(managedHttpReader({
  resolve:async host=>{
   if(++lookups===4){started();await wait;}
   return {host,owner:'o',project:'p',epoch:'e',revision:'1',container:'a'.repeat(64),
    runtime:'php',mode:'docker',status:'running',eligible:true};
  },
  acquire:async()=>({async confirmFinished(){finished++;done();}}),
  connect:async()=>{
   upstream=createConnection(php,'127.0.0.1');
   await once(upstream,'connect');
   return upstream;
  },
 }),true));
 const submission=request({host:'127.0.0.1',port,method:'POST',agent:false,headers:{
  Host:'a.example.test',Origin:'https://a.example.test','Content-Type':'application/x-www-form-urlencoded','Content-Length':3,
 }});
 const response=once(submission,'response');
 submission.end('a=1');
 try{
  await ready;
  t.mock.timers.tick(12000);
  const [res]=await response;
  res.resume();
  assert.equal(res.statusCode,503);
  assert.equal(res.headers['retry-after'],'5');
  assert.equal(finished,0);
 }finally{release();}
 await released;
 assert.equal(upstream.destroyed,true);
 assert.deepEqual([lookups,upstream.bytesWritten,finished],[4,0,1]);
});

test('the startup timer cannot replace a dispatched PHP response with a retry',{timeout:5000},async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let dispatched=0,finished=0;
 const php=await listen(t,(_req,res)=>{
  dispatched++;
  t.mock.timers.tick(13000);
  assert.equal(finished,0);
  res.end('gotowe');
 });
 const port=await listen(t,managedGateway(managedHttpReader({
  resolve:async host=>({host,owner:'o',project:'p',epoch:'e',revision:'1',container:'a'.repeat(64),
   runtime:'php',mode:'docker',status:'running',eligible:true}),
  acquire:async()=>({async confirmFinished(){finished++;}}),
  connect:async()=>{const s=createConnection(php,'127.0.0.1');await once(s,'connect');return s;},
 })));
 const result=await call(port);
 assert.equal(result.status,200);
 assert.equal(result.headers['retry-after'],undefined);
 assert.equal(result.body,'gotowe');
 assert.deepEqual([dispatched,finished],[1,1]);
});
