import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {registerProjectMembersApi} from '../src/projectMembersApi.js';

const owner={id:'123e4567-e89b-42d3-a456-426614174000',role:'user'};
const collaborator={id:'123e4567-e89b-42d3-a456-426614174001',role:'user'};
const disabled={id:'123e4567-e89b-42d3-a456-426614174002',role:'user'};
const project={id:'123e4567-e89b-42d3-a456-426614174010',user_id:owner.id};

function setup(){
 const members=new Map<string,any>(),events:string[]=[];
 const accounts=new Map([['collaborator',{id:collaborator.id,username:'collaborator',disabled:false}],['disabled',{id:disabled.id,username:'disabled',disabled:true}],['owner',{id:owner.id,username:'owner',disabled:false}]]);
 const store={
  findProject:async(id:string)=>id===project.id?project:null,
  listMembers:async(id:string)=>[...members.values()].filter(member=>member.project_id===id),
  findAccount:async(username:string)=>accounts.get(username)??null,
  findMember:async(projectId:string,userId:string)=>members.get(`${projectId}:${userId}`)??null,
  addMember:async(actorId:string,projectId:string,target:any,permissions:any)=>{const member={project_id:projectId,user_id:target.id,username:target.username,permissions,created_at:new Date('2026-09-29T00:00:00Z')};members.set(`${projectId}:${target.id}`,member);events.push(`add:${actorId}`);return member;},
  updateMember:async(actorId:string,projectId:string,userId:string,permissions:any)=>{const key=`${projectId}:${userId}`,member=members.get(key);if(!member)return null;const updated={...member,permissions};members.set(key,updated);events.push(`update:${actorId}`);return updated;},
  removeMember:async(actorId:string,projectId:string,userId:string)=>{const deleted=members.delete(`${projectId}:${userId}`);if(deleted)events.push(`remove:${actorId}`);return deleted;}
 };
 const app=Fastify({logger:false});
 app.decorateRequest('user',null);
 app.addHook('preHandler',async(req:any)=>{const id=String(req.headers['x-test-user']??'');req.user=req.headers['x-test-role']==='admin'?{id,role:'admin'}:id===owner.id?owner:id===collaborator.id?collaborator:id===disabled.id?disabled:null;});
 app.setErrorHandler((error:any,_req,reply)=>reply.code(error.statusCode??500).send({error:error.message}));
 registerProjectMembersApi(app,store);
 return {app,members,events};
}

test('owner can add, update, list, and revoke a member without leaking unrelated account fields',async()=>{
 const {app,events}=setup();
 const created=await app.inject({method:'POST',url:`/api/projects/${project.id}/members`,headers:{'x-test-user':owner.id},payload:{username:'collaborator',permissions:{files:true,logs:true}}});
 assert.equal(created.statusCode,201,created.body);assert.deepEqual(created.json().permissions,{files:true,project_control:false,terminal:false,logs:true,databases:false,sftp:false});
 const list=await app.inject({method:'GET',url:`/api/projects/${project.id}/members`,headers:{'x-test-user':owner.id}});
 assert.equal(list.statusCode,200);assert.deepEqual(Object.keys(list.json()[0]).sort(),['created_at','permissions','user_id','username']);
 const updated=await app.inject({method:'PATCH',url:`/api/projects/${project.id}/members/${collaborator.id}`,headers:{'x-test-user':owner.id},payload:{permissions:{terminal:true}}});
 assert.equal(updated.statusCode,200);assert.equal(updated.json().permissions.terminal,true);assert.equal(updated.json().permissions.files,false);
 const removed=await app.inject({method:'DELETE',url:`/api/projects/${project.id}/members/${collaborator.id}`,headers:{'x-test-user':owner.id}});
 assert.equal(removed.statusCode,200);assert.deepEqual(events,['add:'+owner.id,'update:'+owner.id,'remove:'+owner.id]);
 await app.close();
});

test('only owner or admin can manage members and inaccessible projects stay hidden',async()=>{
 const {app}=setup();
 for(const request of [
  {method:'GET',url:`/api/projects/${project.id}/members`},
  {method:'POST',url:`/api/projects/${project.id}/members`,payload:{username:'collaborator',permissions:{files:true}}}
 ]){
  const response=await app.inject({...request,headers:{'x-test-user':collaborator.id}});
  assert.equal(response.statusCode,404);
 }
 const missing=await app.inject({method:'GET',url:'/api/projects/123e4567-e89b-42d3-a456-426614174099/members',headers:{'x-test-user':owner.id}});
 assert.equal(missing.statusCode,404);
 await app.close();
});

test('member creation rejects malformed permissions, disabled users, owner duplication, and duplicate usernames',async()=>{
 const {app}=setup();
 const send=(username:string,permissions:unknown)=>app.inject({method:'POST',url:`/api/projects/${project.id}/members`,headers:{'x-test-user':owner.id},payload:{username,permissions}});
 assert.equal((await send('collaborator',{host_shell:true})).statusCode,400);
 assert.equal((await send('collaborator',{files:'yes'})).statusCode,400);
 assert.equal((await send('disabled',{files:true})).statusCode,409);
 assert.equal((await send('owner',{files:true})).statusCode,409);
 const missing=await send('nosuchuser',{files:true});assert.equal(missing.statusCode,404,missing.body);
 assert.equal((await send('collaborator',{files:true})).statusCode,201);
 assert.equal((await send('collaborator',{logs:true})).statusCode,409);
 await app.close();
});

test('administrator retains the existing project member management override',async()=>{
 const {app}=setup();
 const response=await app.inject({method:'GET',url:`/api/projects/${project.id}/members`,headers:{'x-test-user':'123e4567-e89b-42d3-a456-426614174003','x-test-role':'admin'}});
 assert.equal(response.statusCode,200,response.body);
 await app.close();
});
