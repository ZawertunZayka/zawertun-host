import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizeExecutionMode} from '../src/executionMode.js';

test('omitted execution mode uses lightweight hosting for Static and isolated Docker for PHP',()=>{
 assert.equal(normalizeExecutionMode('static'), 'static');
 assert.equal(normalizeExecutionMode('php'), 'docker');
});

test('new static projects cannot create Docker containers while PHP stays isolated',()=>{
 assert.throws(()=>normalizeExecutionMode('static','docker'),(error:any)=>error.statusCode===400);
 assert.equal(normalizeExecutionMode('php','docker'), 'docker');
});

test('lightweight mode is available only for Static runtime',()=>{
 assert.equal(normalizeExecutionMode('static','static'), 'static');
 assert.throws(()=>normalizeExecutionMode('php','static'));
});

test('unknown execution modes are rejected',()=>{
 assert.throws(()=>normalizeExecutionMode('static','host'));
});

test('invalid execution mode is a client error',()=>{
 assert.throws(()=>normalizeExecutionMode('static','host'),(error:any)=>error.statusCode===400);
});

test('new PHP projects cannot select the unfinished shared runtime',()=>{
 assert.throws(()=>normalizeExecutionMode('php','shared_php'),(error:any)=>error.statusCode===400);
});
