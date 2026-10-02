import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getTableConfig} from 'drizzle-orm/pg-core';
import {project_members} from '../src/schema.js';

test('project membership uses a composite project/user key and JSON permissions',()=>{
 const config=getTableConfig(project_members);
 assert.deepEqual(config.primaryKeys[0].columns.map(column=>column.name),['project_id','user_id']);
 assert.equal(config.columns.find(column=>column.name==='permissions')?.getSQLType(),'jsonb');
});

test('project membership cascades when either account or project is deleted',()=>{
 const config=getTableConfig(project_members);
 assert.equal(config.foreignKeys.length,2);
 assert.deepEqual(config.foreignKeys.map(fk=>fk.onDelete).sort(),['cascade','cascade']);
});
