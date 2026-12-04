import {db} from './db.js';
import {users,projects,sessions} from './schema.js';
import {eq} from 'drizzle-orm';
import {docker,cname,inspect,exclusive,stopSftp,reloadProxy} from './runtime.js';
import {createAccountAdmin} from './accountAdmin.js';
import {stopNet2Ftp} from './net2ftp.js';

const service=createAccountAdmin({
 exclusive,
 store:{
  setBan:async(userId,until,reason)=>{const rows=await db.update(users).set({banned:true,banned_until:until,ban_reason:reason??null}).where(eq(users.id,userId)).returning({id:users.id});if(!rows.length)throw Object.assign(new Error('User not found'),{statusCode:404});},
  clearBan:async(userId)=>{const rows=await db.update(users).set({banned:false,banned_until:null,ban_reason:null}).where(eq(users.id,userId)).returning({id:users.id});if(!rows.length)throw Object.assign(new Error('User not found'),{statusCode:404});},
  deleteSessions:async(userId)=>{await db.delete(sessions).where(eq(sessions.user_id,userId));},
  listProjects:async(userId)=>db.select({id:projects.id,execution_mode:projects.execution_mode}).from(projects).where(eq(projects.user_id,userId))
 },
 containers:{
  stopProject:async(id)=>{const state=await inspect(id);if(state?.State.Running)await docker.getContainer(cname(id)).stop({t:3});},
  stopSftp,
  stopNet2Ftp:async(id)=>{await stopNet2Ftp(id);},
  stopStaticProject:async(id)=>{await db.update(projects).set({status:'stopped'}).where(eq(projects.id,id));await reloadProxy();}
 }
});

export const applyBan=service.applyBan;
export const liftBan=service.liftBan;
