import {test} from 'node:test';
import assert from 'node:assert/strict';
import {enforceTerminalProjectAccess} from '../src/terminalAccess.js';

test('terminal permission recheck keeps an authorized socket open',async()=>{
 const closed:number[]=[];
 assert.equal(await enforceTerminalProjectAccess({close:(code:number)=>closed.push(code)},async()=>{}),true);
 assert.deepEqual(closed,[]);
});

test('terminal permission revocation closes the socket with policy violation code',async()=>{
 const closed:number[]=[];
 assert.equal(await enforceTerminalProjectAccess({close:(code:number)=>closed.push(code)},async()=>{throw Error('no longer authorized');}),false);
 assert.deepEqual(closed,[1008]);
});
