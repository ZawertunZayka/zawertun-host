import {test} from 'node:test';
import assert from 'node:assert/strict';
import {presentActivity} from '../src/activityFeed.js';

test('account activity is translated and project names are scoped to accessible projects',()=>{
 const allowed='123e4567-e89b-42d3-a456-426614174000';
 const secret='123e4567-e89b-42d3-a456-426614174001';
 const events=presentActivity([
  {id:'1',action:`project.create:${allowed}`,created_at:'2026-10-11T08:00:00Z'},
  {id:'2',action:`database.create:${secret}`,created_at:'2026-10-11T08:01:00Z'},
  {id:'3',action:'messenger.message:private-conversation-id',created_at:'2026-10-11T08:02:00Z'},
  {id:'4',action:'unexpected:secret-value',created_at:'2026-10-11T08:03:00Z'},
 ],new Set([allowed]));
 assert.deepEqual(events.map(x=>x.label),['Utworzono projekt','Utworzono bazę danych','Wysłano wiadomość w komunikatorze']);
 assert.equal(events[0].project_id,allowed);
 assert.equal(events[1].project_id,null);
 assert.equal(events[2].project_id,null);
 assert.ok(events.every(x=>!JSON.stringify(x).includes(secret)));
 assert.ok(events.every(x=>!JSON.stringify(x).includes('private-conversation-id')));
});
