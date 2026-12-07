import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertProjectCapacity,projectCapacityAvailability,projectTypeCapacityMessage} from '../src/projectCapacity.js';
const limits={total:300,static:200,php:100};

test('type limits and total capacity are separate, and type capacity uses Polish message',()=>{
 assert.doesNotThrow(()=>assertProjectCapacity({total:299,static:199,php:100},limits,'static'));
 assert.throws(()=>assertProjectCapacity({total:100,static:0,php:100},limits,'php'),(e:any)=>e.statusCode===409&&e.code==='PROJECT_TYPE_CAPACITY_REACHED'&&e.message===projectTypeCapacityMessage);
 assert.throws(()=>assertProjectCapacity({total:300,static:199,php:99},limits,'static'),(e:any)=>e.statusCode===409&&e.code==='PROJECT_TOTAL_CAPACITY_REACHED');
});
test('availability cannot advertise slots beyond remaining total capacity',()=>{
 assert.deepEqual(projectCapacityAvailability({total:299,static:100,php:50},limits),{total:{used:299,limit:300,available:1},static:{used:100,limit:200,available:1},php:{used:50,limit:100,available:1}});
});
test('reducing limits below existing occupancy reports zero without deleting or hiding excess',()=>{
 assert.deepEqual(projectCapacityAvailability({total:5,static:3,php:2},{total:2,static:1,php:1}),{total:{used:5,limit:2,available:0},static:{used:3,limit:1,available:0},php:{used:2,limit:1,available:0}});
 assert.throws(()=>assertProjectCapacity({total:5,static:3,php:2},{total:2,static:1,php:1},'static'));
});
