import {test} from 'node:test';
import assert from 'node:assert/strict';
import {postgresAdminRoleSql} from '../apps/backend/src/postgresAdmin.js';

test('PostgreSQL admin role password DDL accepts only configured hex secrets',()=>{
 const password='a'.repeat(64);
 assert.equal(postgresAdminRoleSql('alter',password),`ALTER ROLE zh_pgadmin WITH LOGIN PASSWORD '${password}'`);
 assert.throws(()=>postgresAdminRoleSql('alter',`'; DROP ROLE zawertun; --`),/invalid/i);
});
