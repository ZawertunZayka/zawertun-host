import {test} from 'node:test';
import assert from 'node:assert/strict';
import {effectiveProjectPermissions,hasProjectPermission,normalizeProjectPermissions} from '../src/projectPermissions.js';

test('missing collaborator permissions are denied by default',()=>{
 const permissions=normalizeProjectPermissions({});
 assert.deepEqual(permissions,{files:false,project_control:false,terminal:false,logs:false,databases:false,sftp:false});
 assert.equal(hasProjectPermission(permissions,'files'),false);
});

test('only explicitly granted project permissions are enabled',()=>{
 const permissions=normalizeProjectPermissions({files:true,terminal:false});
 assert.equal(hasProjectPermission(permissions,'files'),true);
 assert.equal(hasProjectPermission(permissions,'terminal'),false);
 assert.equal(hasProjectPermission(permissions,'databases'),false);
});

test('project owners and administrators receive all project permissions',()=>{
 const all={files:true,project_control:true,terminal:true,logs:true,databases:true,sftp:true};
 assert.deepEqual(effectiveProjectPermissions({}, {owner:true}),all);
 assert.deepEqual(effectiveProjectPermissions({}, {admin:true}),all);
});

test('unknown project permissions are rejected',()=>{
 assert.throws(()=>normalizeProjectPermissions({host_shell:true}),/unknown permission/i);
});

test('non-boolean permission values are rejected',()=>{
 assert.throws(()=>normalizeProjectPermissions({files:'true'}),/must be boolean/i);
});

test('invalid permission containers are rejected',()=>{
 for(const input of [null,[],false,'files'])assert.throws(()=>normalizeProjectPermissions(input),/permission object/i);
});
