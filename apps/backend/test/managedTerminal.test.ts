import {test} from 'node:test';
import {PassThrough} from 'node:stream';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {managedTerminal,terminalBindingCurrent,type TerminalRuntime} from '../src/managedTerminal.js';

const actor={id:randomUUID(),role:'admin'};
const project={id:randomUUID(),user_id:randomUUID(),runtime:'php',execution_mode:'docker',container_id:'a'.repeat(64)};
const target={owner:project.user_id,project:project.id};
test('terminal binds current session role, project owner and exact runtime',()=>{
 assert.ok(terminalBindingCurrent(actor,{...actor},project,{...project}));
 for(const current of [null,{...actor,role:'user'},{...actor,id:randomUUID()}])
  assert.equal(terminalBindingCurrent(actor,current,project,project),false);
 for(const key of Object.keys(project))
  assert.equal(terminalBindingCurrent(actor,actor,project,{...project,[key]:'changed'}),false);
});

function fixture(){
 const abort=new AbortController(),events:string[]=[];
 const io=new PassThrough();
 const acquire:TerminalRuntime=async input=>{
  assert.deepEqual(input,{...target,kind:'terminal'});
  events.push('reserve');
  return {
   async confirmFinished(){events.push('release');},
   async attachTerminal(){
    events.push('attach');
    return {io,async resize(){events.push('resize');}};
   },
  };
 };
 return {abort,events,acquire,io};
}
test('cancelled admission releases the unused lease before shell creation',async()=>{
 const {abort,events,acquire}=fixture();
 const t=managedTerminal(acquire,target,abort.signal,async()=>{},async()=>{});
 const result=t.start();
 abort.abort();
 await assert.rejects(result);
 assert.deepEqual(events,['reserve','release']);
});
test('revoked permission during wake prevents attachment',async()=>{
 const {abort,events,acquire}=fixture();
 const t=managedTerminal(acquire,target,abort.signal,async()=>{throw Error('revoked');},async()=>{});
 await assert.rejects(t.start(),/revoked/);
 assert.deepEqual(events,['reserve','release']);
});
test('shell attachment is one-shot and only the manager releases it',async()=>{
 const {abort,events,acquire,io}=fixture();
 const t=managedTerminal(acquire,target,abort.signal,async()=>events.push('authorize'),async()=>{});
 assert.equal(await t.start(),io);
 await t.resize({w:80,h:20});
 await assert.rejects(t.start(),/ALREADY_STARTED/);
 abort.abort();
 io.destroy();
 assert.deepEqual(events,['reserve','authorize','attach','resize']);
});
test('an uncertain start is never turned into a successful release',async()=>{
 const {abort,events,acquire}=fixture();
 const t=managedTerminal(async input=>({...await acquire(input),async attachTerminal(){throw Error('no ACK');}}),
  target,abort.signal,async()=>{},async()=>{});
 await assert.rejects(t.start(),/no ACK/);
 assert.deepEqual(events,['reserve']);
});
