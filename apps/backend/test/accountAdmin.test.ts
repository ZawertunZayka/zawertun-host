import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAccountAdmin} from '../src/accountAdmin.js';

function fakeSystem(){
 const events:string[]=[];let banned=false;
 const service=createAccountAdmin({
  exclusive:async<T>(fn:()=>Promise<T>)=>fn(),
  store:{setBan:async()=>{banned=true;events.push('ban');},clearBan:async()=>{banned=false;events.push('unban');},deleteSessions:async()=>{events.push('sessions');},listProjects:async()=>[{id:'p-a',execution_mode:'docker'},{id:'p-b',execution_mode:'docker'}]},
  containers:{stopProject:async(id:string)=>{events.push(`project:${id}`);if(id==='p-b')throw Error('stop failed');},stopSftp:async(id:string)=>{events.push(`sftp:${id}`);},stopNet2Ftp:async(id:string)=>{events.push(`net2ftp:${id}`);}}
 });
 return {service,events,isBanned:()=>banned};
}

test('ban persists and revokes sessions before attempting every owned runtime',async()=>{
 const fake=fakeSystem();
 const result=await fake.service.applyBan('user-a',new Date('2026-09-25T00:00:00Z'),'abuse');
 assert.equal(fake.isBanned(),true);
 assert.deepEqual(fake.events,['ban','sessions','project:p-a','sftp:p-a','net2ftp:p-a','project:p-b','sftp:p-b','net2ftp:p-b']);
 assert.deepEqual(result,{stoppedProjects:1,failures:['p-b']});
});

test('lifting a ban never starts project or SFTP containers',async()=>{
 const fake=fakeSystem();
 await fake.service.liftBan('user-a');
 assert.equal(fake.isBanned(),false);
 assert.deepEqual(fake.events,['unban']);
});

test('banning a static project stops its route without container or SFTP operations',async()=>{
 const events:string[]=[];
 const service=createAccountAdmin({
  exclusive:async<T>(fn:()=>Promise<T>)=>fn(),
  store:{setBan:async()=>{events.push('ban');},clearBan:async()=>{},deleteSessions:async()=>{events.push('sessions');},listProjects:async()=>[{id:'static-a',execution_mode:'static'}]},
  containers:{stopProject:async(id)=>{events.push(`project:${id}`);},stopSftp:async(id)=>{events.push(`sftp:${id}`);},stopStaticProject:async(id)=>{events.push(`static:${id}`);}}
 });
 const result=await service.applyBan('user-a',null,'abuse');
 assert.deepEqual(events,['ban','sessions','static:static-a']);
 assert.deepEqual(result,{stoppedProjects:1,failures:[]});
});
