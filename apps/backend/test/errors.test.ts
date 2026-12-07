import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerErrorHandler} from '../src/errors.js';

test('service backpressure is actionable while internal failure details stay private',async()=>{
 const app=Fastify();
 registerErrorHandler(app);
 app.get('/busy',async()=>{throw Object.assign(new Error('REPORT_CAPACITY_REACHED'),{statusCode:503});});
 app.get('/sftp',async()=>{throw Object.assign(new Error('SFTP_CONFIGURATION_UNCERTAIN'),{statusCode:503});});
 app.get('/sftp-private',async()=>{throw Object.assign(new Error('PUBLIC_KEY=private input'),{statusCode:503,code:'SFTP_CONFIGURATION_UNCERTAIN'});});
 app.get('/broken',async()=>{throw Object.assign(new Error('database connection: private credential'),{statusCode:503});});
 try{
  assert.equal((await app.inject('/busy')).json().error,'REPORT_CAPACITY_REACHED');
  assert.equal((await app.inject('/sftp')).json().error,'SFTP_CONFIGURATION_UNCERTAIN');
  assert.doesNotMatch((await app.inject('/sftp-private')).body,/PUBLIC_KEY|private input/);
  const broken=await app.inject('/broken');
  assert.equal(broken.statusCode,503);
  assert.doesNotMatch(broken.body,/private|credential|connection/);
 }finally{await app.close();}
});
