import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {createHealthMonitor} from '../src/healthMonitor.js';

test('health reports partial failure and coalesces concurrent callers',async()=>{
 let probes=0;
 const monitor=createHealthMonitor({
  working:async()=>{probes++;},
  failed:async()=>{throw new Error('private connection details');},
 });
 const [first,second]=await Promise.all([monitor(),monitor()]);
 assert.deepEqual(first,second);
 assert.equal(first.working,'ok');
 assert.equal(first.failed,'unavailable');
 assert.equal(probes,1);
 assert.doesNotMatch(JSON.stringify(first),/private/);
});

test('stalled health probe times out without creating more connection attempts',async()=>{
 let probes=0,release!:()=>void;
 const stalled=new Promise<void>(resolve=>{release=resolve;});
 const monitor=createHealthMonitor({storage:()=>{probes++;return stalled;}},{timeoutMs:20,ttlMs:1});
 assert.equal((await monitor()).storage,'unavailable');
 await delay(5);
 assert.equal((await monitor()).storage,'unavailable');
 assert.equal(probes,1);
 release();
 await delay(5);
 assert.equal((await monitor()).storage,'ok');
 assert.equal(probes,2);
});
