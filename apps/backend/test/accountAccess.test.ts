import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isUserBlocked} from '../src/accountAccess.js';

test('disabled remains blocking after a temporary ban expires',()=>{
  assert.equal(isUserBlocked({disabled:true,banned:true,bannedUntil:new Date('2026-09-23T00:00:00Z')},new Date('2026-09-24T00:00:00Z')),true);
});

test('an expired temporary ban does not block an enabled user',()=>{
  assert.equal(isUserBlocked({disabled:false,banned:true,bannedUntil:new Date('2026-09-23T00:00:00Z')},new Date('2026-09-24T00:00:00Z')),false);
});

test('a permanent ban blocks without an expiry',()=>{
  assert.equal(isUserBlocked({disabled:false,banned:true,bannedUntil:null}),true);
});

test('an unbanned enabled user remains available',()=>{
  assert.equal(isUserBlocked({disabled:false,banned:false,bannedUntil:null}),false);
});
