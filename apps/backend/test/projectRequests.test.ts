import {test} from 'node:test';
import assert from 'node:assert/strict';
import {physicalCapacitySnapshot,physicalReservationFits} from '../src/projectRequestCore.js';
import {requestInput,reviewInput,isActiveRequest} from '../src/projectRequests.js';
const mib=1024*1024;

test('physical reservation admission counts unbacked rows and excludes stale or missing broker evidence',()=>{
 const raw={disk_free:2000*mib,disk_free_reserve:100*mib,active_storage_reserved:500*mib,active_storage_limit:2000*mib};
 const observation=physicalCapacitySnapshot(raw,10000);
 assert.equal(physicalReservationFits(observation,500,500,500,10001),true);
 assert.equal(physicalReservationFits(observation,1500,500,500,10001),false,'unbacked creating rows still occupy disk budget');
 assert.equal(physicalReservationFits(observation,500,1000,501,10001),false,'approved reservations count before images exist');
 assert.equal(physicalReservationFits(observation,500,0,500,15001),false);
 assert.equal(physicalReservationFits(observation,500,0,500,9999),false);
 assert.equal(physicalReservationFits(null,0,0,64),false);
 assert.equal(physicalCapacitySnapshot({...raw,disk_free:-1}),null);
 assert.equal(physicalCapacitySnapshot({...raw,active_storage_limit:'2000'}),null);
 const lowFree=physicalCapacitySnapshot({...raw,disk_free:700*mib},10000);
 assert.equal(physicalReservationFits(lowFree,1000,0,500,10001),false,'remaining free reserve cannot be consumed by delayed allocation');
});
test('request payload validation is bounded, trimmed and has no implicit capacity or account overrides',()=>{
 const valid={project_name:'  Lekcja  ',type:'php',justification:'Projekt jest potrzebny na szkolne zajęcia.',purpose:'Nauka programowania PHP.',comment:'Opis'};
 assert.equal(requestInput.parse(valid).project_name,'Lekcja');
 assert.equal(requestInput.safeParse({...valid,max_projects:99}).success,false);
 assert.equal(requestInput.safeParse({...valid,type:'docker'}).success,false);
 assert.equal(requestInput.safeParse({...valid,justification:'krótko'}).success,false);
 assert.equal(requestInput.safeParse({...valid,purpose:'x'.repeat(1001)}).success,false);
 assert.equal(reviewInput.safeParse({status:'fulfilled'}).success,false);
 assert.equal(reviewInput.safeParse({status:'approved',expires_at:'2099-01-01'}).success,false);
 assert.deepEqual(['pending','waiting','approved','rejected','cancelled','expired','fulfilled'].map(s=>isActiveRequest(s as any)),[true,true,true,false,false,false,false]);
});

test('physical inventory accepts only bounded unique canonical account identities',()=>{
 const raw={disk_free:1000,disk_free_reserve:1,active_storage_reserved:100,active_storage_limit:2000};
 const owner='11111111-1111-4111-8111-111111111111';
 assert.equal(physicalCapacitySnapshot({...raw,account_pool_ids:[owner]})?.backedAccounts?.has(owner),true);
 for(const ids of [[owner,owner],['../bad'],[null],Array(10001).fill(owner)])assert.equal(physicalCapacitySnapshot({...raw,account_pool_ids:ids}),null);
});
