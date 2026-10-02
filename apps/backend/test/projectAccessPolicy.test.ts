import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveProjectAccess,visibleProjectAccess} from '../src/projectAccessPolicy.js';

const project={id:'project-a',user_id:'owner-a'};
const all={files:true,project_control:true,terminal:true,logs:true,databases:true,sftp:true};

test('owner and administrator receive every project permission without membership rows',()=>{
 assert.deepEqual(resolveProjectAccess({project,actorId:'owner-a',actorRole:'user',membershipPermissions:null}),{isOwner:true,permissions:all});
 assert.deepEqual(resolveProjectAccess({project,actorId:'admin-a',actorRole:'admin',membershipPermissions:null}),{isOwner:false,permissions:all});
});

test('collaborator receives only explicitly granted permissions',()=>{
 const access=resolveProjectAccess({project,actorId:'collaborator-a',actorRole:'user',membershipPermissions:{files:true,logs:true}});
 assert.equal(access?.isOwner,false);
 assert.deepEqual(access?.permissions,{files:true,project_control:false,terminal:false,logs:true,databases:false,sftp:false});
 assert.equal(resolveProjectAccess({project,actorId:'collaborator-a',actorRole:'user',membershipPermissions:{files:true}},'files')?.permissions.files,true);
 assert.equal(resolveProjectAccess({project,actorId:'collaborator-a',actorRole:'user',membershipPermissions:{files:true}},'terminal'),null);
});

test('missing projects, missing memberships, and malformed stored permissions fail closed',()=>{
 assert.equal(resolveProjectAccess({project:null,actorId:'student',actorRole:'user',membershipPermissions:null}),null);
 assert.equal(resolveProjectAccess({project,actorId:'student',actorRole:'user',membershipPermissions:null}),null);
 assert.equal(resolveProjectAccess({project,actorId:'student',actorRole:'user',membershipPermissions:{terminal:'true'}}),null);
});

test('visible project list includes shared projects once and grants only their stored permissions',()=>{
 const owned={...project,name:'Owned'};
 const shared={id:'project-b',user_id:'owner-b',name:'Shared'};
 const visible=visibleProjectAccess([owned],[{project:shared,permissions:{files:true}},{project:owned,permissions:{terminal:true}}],'owner-a','user');
 assert.deepEqual(visible,[
  {project:owned,isOwner:true,permissions:all},
  {project:shared,isOwner:false,permissions:{files:true,project_control:false,terminal:false,logs:false,databases:false,sftp:false}}
 ]);
});
