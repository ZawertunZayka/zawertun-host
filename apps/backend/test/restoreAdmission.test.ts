import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resumeRestoredRuntime} from '../src/restoreAdmission.js';
const input={projectId:'123e4567-e89b-42d3-a456-426614174000',ownerId:'223e4567-e89b-42d3-a456-426614174000',state:'running',runtime:'php'};
test('restore admission validates before SQL and never starts previously stopped runtime',async()=>{
 let queries=0,starts=0;const sql:any={begin:async()=>{queries++;throw new Error('unexpected')}};
 await assert.rejects(resumeRestoredRuntime(sql,{...input,projectId:'invalid'},async()=>{starts++;}),{code:'RESTORE_RUNTIME_INVALID'});
 for(const state of ['exited','created'])assert.equal(await resumeRestoredRuntime(sql,{...input,state},async()=>{starts++;}),false);
 assert.equal(queries,0);assert.equal(starts,0);
});
test('restore admission redacts database diagnostics and does not invoke Docker on uncertainty',async()=>{
 let starts=0;const secret='PRIVATE RESTORE CONFIGURATION';const sql:any={begin:async()=>{throw Object.assign(new Error(secret),{detail:secret,parameters:[secret]});}};
 await assert.rejects(resumeRestoredRuntime(sql,input,async()=>{starts++;}),(error:any)=>error.code==='RESTORE_RUNTIME_UNCONFIRMED'&&!error.message.includes(secret)&&error.detail===undefined&&error.parameters===undefined&&error.cause===undefined);
 assert.equal(starts,0);
});
