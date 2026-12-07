import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readStorageMode} from '../src/storageMode.js';
test('storage policy permits only explicit operator modes',()=>{
 assert.equal(readStorageMode('project'),'project');assert.equal(readStorageMode('account'),'account');
 for(const value of ['', 'shared', 'ACCOUNT', ' account', 'account ', '../account'])assert.throws(()=>readStorageMode(value),/Invalid storage mode/);
});
