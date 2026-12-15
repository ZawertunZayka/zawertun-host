import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {Sql} from 'postgres';
import {assertRouteReader,openRuntimeGateway} from '../src/runtimeGateway.js';

test('gateway rejects missing role and partial grants before binding',async()=>{
 for(const result of [[],[{allowed:false}],[{allowed:null}]]){
  let calls=0;
  const sql=(async()=>{calls++;return result;}) as unknown as Sql;
  await assert.rejects(assertRouteReader(sql),/PHP_ROUTE_READER_POLICY/);
  assert.equal(calls,1);
 }
 let calls=0;
 const sql=(async()=>{
  if(++calls===1)return [{allowed:true}];
  throw Error('missing column');
 }) as unknown as Sql;
 await assert.rejects(assertRouteReader(sql),/missing column/);
 assert.equal(calls,2);
});
test('listener must be separate from the manager and uploads require forms',async()=>{
 const sql=(async()=>assert.fail()) as unknown as Sql;
 const settings={directory:'/tmp/reader',runtimeDirectory:'/tmp/reader',baseDomain:'example.test'};
 await assert.rejects(openRuntimeGateway(sql,settings),/PHP_GATEWAY_CONFIGURATION/);
 await assert.rejects(openRuntimeGateway(sql,{...settings,uploads:true,directory:'/tmp/other'}),/PHP_GATEWAY_CONFIGURATION/);
});
