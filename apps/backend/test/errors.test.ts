import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerErrorHandler} from '../src/errors.js';

test('service backpressure is actionable while internal failure details stay private',async()=>{
 const app=Fastify();
 registerErrorHandler(app);
 app.get('/busy',async()=>{throw Object.assign(new Error('REPORT_CAPACITY_REACHED'),{statusCode:503});});
 app.get('/broken',async()=>{throw Object.assign(new Error('database connection: private credential'),{statusCode:503});});
 try{
  assert.equal((await app.inject('/busy')).json().error,'REPORT_CAPACITY_REACHED');
  const broken=await app.inject('/broken');
  assert.equal(broken.statusCode,503);
  assert.doesNotMatch(broken.body,/private|credential|connection/);
 }finally{await app.close();}
});
