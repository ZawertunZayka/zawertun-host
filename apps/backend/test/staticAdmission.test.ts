import {test} from 'node:test';
import assert from 'node:assert/strict';
import {staticAdmission} from '../src/staticAdmission.js';

function hold(){
 let release!:()=>void;
 const wait=new Promise<void>(r=>{release=r;});
 return {wait,release};
}

test('rotates projects and checks current authorization only after a slot opens',async()=>{
 const run=staticAdmission('python');
 const busy=()=>assert.fail('unexpected rejection');
 const gates=[hold(),hold()];
 const inflight=gates.map(g=>run('site',()=>g.wait,busy));
 const order:string[]=[];
 let enabled=true;
 const queued=['one','one','two'].map(id=>run(id,async()=>{
  order.push(id);
  return enabled;
 },busy));
 await Promise.resolve();
 assert.deepEqual(order,[]);
 enabled=false;
 gates[0].release();
 assert.deepEqual(await Promise.all(queued),[false,false,false]);
 assert.deepEqual(order,['one','two','one']);
 gates.forEach(g=>g.release());
 await Promise.all(inflight);
});

test('one project cannot fill the queue and failures return permits',async()=>{
 const run=staticAdmission('rust');
 const gate=hold();
 const serve=async()=>{await gate.wait;return true;};
 const busy=()=>false;
 const jobs=Array.from({length:96},()=>run('one',serve,busy));
 assert.equal(await run('one',serve,busy),false);
 for(let i=96;i<300;i++)jobs.push(run('site'+i,serve,busy));
 assert.equal(await run('overflow',serve,busy),false);
 gate.release();
 assert.ok((await Promise.all(jobs)).every(Boolean));
 for(let i=0;i<33;i++)await assert.rejects(run('bad',async()=>{throw Error('SQL');},busy),/SQL/);
 assert.equal(await run('ok',serve,busy),true);
});

test('expired requests never execute a late query',async()=>{
 const run=staticAdmission('python',10);
 const gate=hold();
 const jobs=Array.from({length:2},()=>run('one',()=>gate.wait,()=>assert.fail()));
 let queries=0;
 const read=async()=>++queries;
 assert.equal(await run('expired',read,()=>0),0);
 gate.release();
 await Promise.all(jobs);
 assert.equal(await run('fresh',read,()=>0),1);
});

test('Python static traffic occupies at most two of four broker slots',async()=>{
 const run=staticAdmission('python');
 let peak=0,active=0;
 const jobs=Array.from({length:30},(_,i)=>run(String(i),async()=>{
  peak=Math.max(peak,++active);
  await new Promise(resolve=>setImmediate(resolve));
  active--;
 },()=>assert.fail('unexpected refusal')));
 await Promise.all(jobs);
 assert.equal(peak,2);
 assert.equal(active,0);
});
