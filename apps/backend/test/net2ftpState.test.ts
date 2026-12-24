import test from 'node:test';
import assert from 'node:assert/strict';
import {net2ftpState} from '../src/net2ftpState.js';

const project='123e4567-e89b-42d3-a456-426614174000';
const part=(role:string,id:string,running=true)=>({
 Id:id.repeat(64),State:{Running:running,Health:{Status:'healthy'},StartedAt:'2026-12-20T12:00:00Z'},
 Config:{Labels:{'zawertun.project':project,'zawertun.net2ftp':role}},
});
const full={app:part('app','a'),gateway:part('gateway','b'),sftp:part('sftp','c')};

test('a session needs three live companions and is invalidated on restart',()=>{
 const empty=net2ftpState(project,{app:null,gateway:null,sftp:null});
 assert.equal(empty.instance,null);
 assert.equal(empty.partial,false);
 const active=net2ftpState(project,full);
 assert.ok(active.instance);
 assert.equal(active.partial,false);
 for(const role of ['app','gateway','sftp'] as const){
  for(const missing of [null,part(role,'d',false)]){
   const current=net2ftpState(project,{...full,[role]:missing});
   assert.equal(current.instance,null);
   assert.ok(current.partial);
  }
  const restart={...full[role],State:{Running:true,Health:{Status:'healthy'},StartedAt:'2026-12-20T12:05:00Z'}};
  assert.notEqual(net2ftpState(project,{...full,[role]:restart}).instance,active.instance);
 }
});
test('partial recovery refuses mismatched ownership, roles, duplicate IDs and missing metadata',()=>{
 assert.throws(()=>net2ftpState('other',full));
 assert.throws(()=>net2ftpState(project,{...full,sftp:part('app','c',false)}));
 assert.throws(()=>net2ftpState(project,{...full,sftp:part('sftp','b')}));
 assert.throws(()=>net2ftpState(project,{...full,gateway:{...full.gateway,Id:''}}));
 assert.throws(()=>net2ftpState(project,{...full,app:{...full.app,State:{Running:true,StartedAt:''}}}));
});

test('Running alone cannot authorize a session before the gateway reaches FPM',()=>{
 for(const Health of [undefined,{Status:'starting'},{Status:'unhealthy'},{Status:'unavailable'}]){
  const gateway={...full.gateway,State:{...full.gateway.State,Health}};
  const pending=net2ftpState(project,{...full,gateway});
  assert.equal(pending.instance,null);
  assert.equal(pending.partial,false);
 }
});
