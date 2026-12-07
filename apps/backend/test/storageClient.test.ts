import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {storage} from '../src/storage.js';

test('storage transport preserves split UTF-8 and bounds responses',async()=>{
 const root=await mkdtemp(join(tmpdir(),'storage-client-'));
 const socketPath=join(root,'socket');
 const server=http.createServer((request,response)=>{
  request.resume();
  if(request.headers['content-length']==='2'){
   response.writeHead(200,{'content-length':33*1024*1024});response.flushHeaders();return;
  }
  const body=Buffer.from(JSON.stringify({content:'Polski tekst €'}));
  const euro=body.indexOf(Buffer.from('€'));
  response.writeHead(200,{'content-type':'application/json'});
  response.write(body.subarray(0,euro+1));
  setImmediate(()=>response.end(body.subarray(euro+1)));
 });
 await new Promise<void>(resolve=>server.listen(socketPath,resolve));
 try{
  assert.deepEqual(await storage({op:'read'},{socketPath}),{content:'Polski tekst €'});
  await assert.rejects(storage({},{socketPath}),/Storage response limit exceeded/);
 }finally{
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  await rm(root,{recursive:true});
 }
});
