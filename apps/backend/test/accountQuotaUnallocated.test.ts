import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Sql} from 'postgres';
import {planUnallocatedOwnerQuota,type UnallocatedOwnerQuotaInput} from '../src/accountQuotaReconcile.js';

function input():UnallocatedOwnerQuotaInput{
 const owner=randomUUID(),transaction=randomUUID(),sourceConfigSha256='a'.repeat(64);
 const sourceAbsenceRaw=JSON.stringify({format:'account-pool-absent-v1',owner,transaction,sourceConfigSha256,sourceQuotaMb:1200,poolAbsent:true,manifestAbsent:true,bindingsAbsent:true});
 return {owner,transaction,rollbackTransaction:randomUUID(),sourceQuotaMb:1200,targetQuotaMb:512,sourceConfigSha256,sourceAbsenceRaw,sourceAbsenceSha256:createHash('sha256').update(sourceAbsenceRaw).digest('hex')};
}
function changeRaw(value:UnallocatedOwnerQuotaInput,edit:(raw:Record<string,unknown>)=>void){
 const raw=JSON.parse(value.sourceAbsenceRaw);edit(raw);value.sourceAbsenceRaw=JSON.stringify(raw);value.sourceAbsenceSha256=createHash('sha256').update(value.sourceAbsenceRaw).digest('hex');return value;
}
test('unallocated quota rejects ambiguous or mismatched absence evidence before any SQL',async()=>{
 let queries=0;
 const connection={begin:()=>{queries++;throw new Error('SQL_MUST_NOT_RUN');}} as unknown as Sql;
 const invalid=[
  {...input(),owner:'not-a-uuid'}, {...input(),sourceAbsenceSha256:'0'.repeat(64)},
  {...input(),targetQuotaMb:1200}, {...input(),targetQuotaMb:63}, {...input(),sourceQuotaMb:4097},
  {...input(),sourceAbsenceRaw:'x'.repeat(4097)},
 ];
 const same=input();same.rollbackTransaction=same.transaction;invalid.push(same);
 for(const field of ['poolAbsent','manifestAbsent','bindingsAbsent'])invalid.push(changeRaw(input(),raw=>{raw[field]=false;}));
 invalid.push(changeRaw(input(),raw=>{raw.owner=randomUUID();}),changeRaw(input(),raw=>{raw.transaction=randomUUID();}),changeRaw(input(),raw=>{raw.sourceConfigSha256='b'.repeat(64);}),changeRaw(input(),raw=>{raw.sourceQuotaMb=1199;}),changeRaw(input(),raw=>{raw.extra='not-allowed';}));
 const duplicate=input();duplicate.sourceAbsenceRaw=duplicate.sourceAbsenceRaw.replace('"poolAbsent":true','"poolAbsent":false,"poolAbsent":true');duplicate.sourceAbsenceSha256=createHash('sha256').update(duplicate.sourceAbsenceRaw).digest('hex');invalid.push(duplicate);
 for(const value of invalid)await assert.rejects(planUnallocatedOwnerQuota(connection,value),/ACCOUNT_QUOTA_RECONCILE_REFUSED/);
 assert.equal(queries,0);
 await assert.rejects(planUnallocatedOwnerQuota(connection,input()),/SQL_MUST_NOT_RUN/);
 assert.equal(queries,1,'valid syntax proceeds to actual database validation, not an assumed empty snapshot');
});
