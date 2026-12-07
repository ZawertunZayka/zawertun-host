import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyStaticProjectAction,projectStatus,requireProjectContainer,withProjectContainer} from '../src/projectLifecycle.js';

const noDocker={execution_mode:'static',status:'running'};
const docker={execution_mode:'docker',status:'running'};

test('lightweight creation and deletion branches never invoke container operations',async()=>{
 let calls=0;const operation=async()=>{calls++;return 'container';};
 assert.equal(await withProjectContainer(noDocker,operation),undefined);
 assert.equal(await withProjectContainer(docker,operation),'container');
 assert.equal(calls,1);
});

test('lightweight status reads the stored state without inspecting Docker',async()=>{
 let calls=0;
 assert.equal(await projectStatus(noDocker,async()=>{calls++;return 'missing';}),'running');
 assert.equal(await projectStatus({...noDocker,status:'stopped'},async()=>{calls++;return 'running';}),'stopped');
 assert.equal(await projectStatus(docker,async()=>{calls++;return 'exited';}),'exited');
 assert.equal(calls,1);
});

test('lightweight start and stop update persisted routing state without Docker',async()=>{
 const project={...noDocker};const events:string[]=[];
 const deps={updateStatus:async(status:string)=>{events.push(`status:${status}`);},reloadProxy:async()=>{events.push('reload');}};
 assert.equal(await applyStaticProjectAction(project,'stop',deps),true);assert.equal(project.status,'stopped');
 assert.deepEqual(events,['status:stopped','reload']);
 events.length=0;assert.equal(await applyStaticProjectAction(project,'start',deps),true);assert.equal(project.status,'running');
 assert.deepEqual(events,['status:running','reload']);
});

test('failed static route reload restores the previous enabled state',async()=>{
 const project={...noDocker};const states:string[]=[];let attempts=0;
 await assert.rejects(()=>applyStaticProjectAction(project,'stop',{updateStatus:async(s:string)=>{states.push(s);},reloadProxy:async()=>{attempts++;if(attempts===1)throw new Error('invalid config');}}),/invalid config/);
 assert.deepEqual(states,['stopped','running']);assert.equal(project.status,'running');assert.equal(attempts,2);
});

test('container-only APIs reject lightweight projects with HTTP 409',()=>{
 assert.throws(()=>requireProjectContainer(noDocker),(error:any)=>error.statusCode===409);
 assert.doesNotThrow(()=>requireProjectContainer(docker));
});


test('transitional control-plane states cannot masquerade as a running Docker project or restart static hosting',async()=>{
 for(const status of ['creating','deleting','provision_failed','suspended']){
  let calls=0;
  assert.equal(await projectStatus({execution_mode:'docker',status},async()=>{calls++;return 'running';}),status);
  assert.equal(calls,0);
  for(const action of ['start','stop','restart'] as const){
   await assert.rejects(applyStaticProjectAction({execution_mode:'static',status},action,{updateStatus:async()=>{calls++;},reloadProxy:async()=>{calls++;}}),(error:any)=>error.code==='PROJECT_PROVISIONING_STATE_CHANGED');
  }
  assert.equal(calls,0);
 }
});
