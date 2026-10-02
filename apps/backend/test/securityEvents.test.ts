import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildLoginEvent} from '../src/securityEvents.js';

test('login event contains only an opaque ID, source and timestamp',()=>{
 const at=new Date('2026-09-24T12:00:00Z');
 const event=buildLoginEvent('host',at);
 assert.equal(event.id.startsWith('host:'),true);
 assert.deepEqual({source:event.source,createdAt:event.createdAt},{source:'host',createdAt:at});
 assert.equal(Object.keys(event).some(k=>/password|ip|login|email/i.test(k)),false);
});

test('login event rejects unknown sources',()=>{
 assert.throws(()=>buildLoginEvent('admin' as any),/source/i);
});
