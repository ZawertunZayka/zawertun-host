import {test} from 'node:test';
import assert from 'node:assert/strict';
import {RuntimeConfigurationStore,type RuntimeRecipe} from '../src/runtimeConfiguration.js';
const id='123e4567-e89b-42d3-a456-426614174000';
const recipe:RuntimeRecipe={runtime:'php',slug:'school-site',memoryMb:128,nanoCpus:250000000,pidsLimit:64,imageId:'sha256:'+'a'.repeat(64),networkId:'b'.repeat(64)};
test('invalid runtime recipe and identities are rejected before SQL without leaking input',async()=>{
 let queries=0;const store=new RuntimeConfigurationStore({begin:()=>{queries++;throw new Error('unexpected SQL')}} as any);
 for(const field of [{imageId:'PRIVATE INPUT'},{networkId:'short'},{slug:'a;echo SECRET'},{memoryMb:0},{nanoCpus:0},{pidsLimit:0},{runtime:'static-light'}]){
  await assert.rejects(store.begin(id,id,{...recipe,...field} as RuntimeRecipe),(e:any)=>e.code==='RUNTIME_CONFIGURATION_INVALID'&&!String(e.stack).includes('PRIVATE INPUT')&&!String(e.stack).includes('SECRET'));
 }
 await assert.rejects(store.begin('00000000-0000-0000-0000-000000000000',id,recipe),(e:any)=>e.statusCode===400);
 await assert.rejects(store.begin(id,id,recipe,{restore:true,start:true}),(e:any)=>e.statusCode===400);
 await assert.rejects(store.complete(id,id,'bad'),(e:any)=>e.statusCode===400);
 assert.equal(queries,0);
});
test('runtime store never propagates SQL causes, details or parameters',async()=>{
 const raw='PRIVATE DRIVER PARAMETERS';const store=new RuntimeConfigurationStore({begin:async()=>{throw Object.assign(new Error(raw),{detail:raw,parameters:[raw],cause:raw})}} as any);
 for(const operation of [()=>store.begin(id,id,recipe),()=>store.complete(id,id,'c'.repeat(64)),()=>store.uncertain(id,id),()=>store.assertApplied(id,id)]){
  await assert.rejects(operation(),(e:any)=>e.code==='RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN'&&e.statusCode===503&&!String(e.stack).includes(raw)&&e.detail===undefined&&e.parameters===undefined&&e.cause===undefined);
 }
});
