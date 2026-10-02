import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {normalizeProjectPermissions,ProjectPermissions} from './projectPermissions.js';

type Actor={id:string;role:string};
type ProjectRow={id:string;user_id:string};
type AccountRow={id:string;username:string;disabled:boolean};
export type ProjectMemberRow={project_id:string;user_id:string;username:string;permissions:unknown;created_at:Date|string};
export type ProjectMemberStore={
 findProject:(id:string)=>Promise<ProjectRow|null>;
 listMembers:(projectId:string)=>Promise<ProjectMemberRow[]>;
 findAccount:(username:string)=>Promise<AccountRow|null>;
 findMember:(projectId:string,userId:string)=>Promise<ProjectMemberRow|null>;
 addMember:(actorId:string,projectId:string,target:AccountRow,permissions:ProjectPermissions)=>Promise<ProjectMemberRow>;
 updateMember:(actorId:string,projectId:string,userId:string,permissions:ProjectPermissions)=>Promise<ProjectMemberRow|null>;
 removeMember:(actorId:string,projectId:string,userId:string)=>Promise<boolean>;
};

const fail=(statusCode:number,message:string)=>Object.assign(new Error(message),{statusCode});
const deniedPermissions=()=>normalizeProjectPermissions({});
function publicMember(member:ProjectMemberRow){
 let permissions:ProjectPermissions;
 try{permissions=normalizeProjectPermissions(member.permissions);}catch{permissions=deniedPermissions();}
 return {user_id:member.user_id,username:member.username,permissions,created_at:member.created_at};
}

export function registerProjectMembersApi(app:FastifyInstance,store:ProjectMemberStore){
 const projectIdFrom=(req:any)=>z.uuid().parse(req.params.id);
 async function manager(req:any){
  const actor=req.user as Actor|null;
  if(!actor)throw fail(401,'Sign in required');
  const id=projectIdFrom(req),project=await store.findProject(id);
  if(!project||(project.user_id!==actor.id&&actor.role!=='admin'))throw fail(404,'Project not found');
  return {id,project,actor};
 }
 app.get('/api/projects/:id/members',async(req:any)=>{
  const {id}=await manager(req);
  return (await store.listMembers(id)).map(publicMember);
 });
 app.post('/api/projects/:id/members',async(req:any,reply:any)=>{
  const {id,project,actor}=await manager(req);
  const body=z.object({username:z.string().trim().min(3).max(24).regex(/^[A-Za-z0-9_]{3,24}$/),permissions:z.unknown()}).strict().parse(req.body);
  let permissions:ProjectPermissions;
  try{permissions=normalizeProjectPermissions(body.permissions);}catch(error){throw fail(400,(error as Error).message);}
  const target=await store.findAccount(body.username);
  if(!target)throw fail(404,'User not found');
  if(target.disabled)throw fail(409,'User account is disabled');
  if(target.id===actor.id||target.id===project.user_id)throw fail(409,'Project owner cannot be added as a member');
  if(await store.findMember(id,target.id))throw fail(409,'User is already a project member');
  const member=await store.addMember(actor.id,id,target,permissions);
  reply.code(201);return publicMember(member);
 });
 app.patch('/api/projects/:id/members/:userId',async(req:any)=>{
  const {id,project,actor}=await manager(req),userId=z.uuid().parse(req.params.userId);
  if(userId===project.user_id)throw fail(409,'Project owner is not a member');
  const body=z.object({permissions:z.unknown()}).strict().parse(req.body);
  let permissions:ProjectPermissions;
  try{permissions=normalizeProjectPermissions(body.permissions);}catch(error){throw fail(400,(error as Error).message);}
  if(!await store.findMember(id,userId))throw fail(404,'Project member not found');
  const updated=await store.updateMember(actor.id,id,userId,permissions);
  if(!updated)throw fail(404,'Project member not found');
  return publicMember(updated);
 });
 app.delete('/api/projects/:id/members/:userId',async(req:any)=>{
  const {id,project,actor}=await manager(req),userId=z.uuid().parse(req.params.userId);
  if(userId===project.user_id)throw fail(409,'Project owner is not a member');
  if(!await store.findMember(id,userId))throw fail(404,'Project member not found');
  if(!await store.removeMember(actor.id,id,userId))throw fail(404,'Project member not found');
  return {ok:true};
 });
}
