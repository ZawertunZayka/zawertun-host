import {test} from 'node:test';
import assert from 'node:assert/strict';
import {importSkarbnikRows} from '../src/skarbnikEventImport.js';

test('imports ordered rows with opaque source IDs and deletes only after insert',async()=>{
 const inserted:any[]=[],deleted:any[]=[];
 const count=await importSkarbnikRows([{id:2,created_at:'2026-09-24 12:00:02.000000',ip_hash:'must-not-copy'},{id:1,created_at:'2026-09-24 12:00:01.000000',password:'must-not-copy'}],async event=>inserted.push(event),async ids=>deleted.push(...ids));
 assert.equal(count,2);assert.deepEqual(inserted.map(x=>x.id),['skarbnik:1','skarbnik:2']);
 assert.deepEqual(inserted.map(x=>x.source),['skarbnik','skarbnik']);assert.deepEqual(deleted,[1,2]);
 assert.equal(JSON.stringify(inserted).includes('must-not-copy'),false);
});

test('source rows remain when PostgreSQL insert fails',async()=>{
 const deleted:any[]=[];
 await assert.rejects(()=>importSkarbnikRows([{id:3,created_at:'2026-09-24 12:00:00.000000'}],async()=>{throw Error('db down');},async ids=>deleted.push(...ids)),/db down/);
 assert.deepEqual(deleted,[]);
});

test('duplicate deterministic event IDs remain importable idempotently',async()=>{
 const seen=new Set<string>();let deleted=0;
 const importRows=()=>importSkarbnikRows([{id:7,created_at:'2026-09-24 12:00:00.000000'}],async event=>{seen.add(event.id);},async()=>{deleted++;});
 await importRows();await importRows();assert.deepEqual([...seen],['skarbnik:7']);assert.equal(deleted,2);
});
