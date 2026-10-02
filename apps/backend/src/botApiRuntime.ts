import {db,sql} from './db.js';
import {users,projects,security_events,bot_action_keys,audit_logs} from './schema.js';
import {and,eq,ilike,inArray,isNull} from 'drizzle-orm';
import {randomUUID} from 'node:crypto';
import {docker,inspect} from './runtime.js';
import {projectStatus} from './projectLifecycle.js';
import {applyBan,liftBan} from './accountAdminRuntime.js';
import {botApi,roleChangeAllowed,BotApiDependencies} from './botApi.js';
import {createIdempotentActionRunner} from './botActionKeys.js';
import {config} from './config.js';

const actionRunner=createIdempotentActionRunner({
 get:async(key)=>{const [row]=await db.select().from(bot_action_keys).where(eq(bot_action_keys.idempotency_key,key)).limit(1);return row?{action:row.action,complete:row.completed,result:row.result}:undefined;},
 begin:async(key,action)=>{await db.insert(bot_action_keys).values({idempotency_key:key,action,completed:false}).onConflictDoNothing();},
 complete:async(key,result)=>{await db.update(bot_action_keys).set({result,completed:true}).where(eq(bot_action_keys.idempotency_key,key));}
});

async function listUsers(query?:string){
 const rows=await db.select({id:users.id,username:users.username,role:users.role,disabled:users.disabled,banned:users.banned,bannedUntil:users.banned_until}).from(users).where(query?ilike(users.username,`%${query}%`):undefined).limit(100);
 return Promise.all(rows.map(async user=>{
  const owned=await db.select({slug:projects.slug,runtime:projects.runtime,status:projects.status,id:projects.id,execution_mode:projects.execution_mode}).from(projects).where(eq(projects.user_id,user.id));
  const projectList=await Promise.all(owned.map(async p=>({slug:p.slug,runtime:p.runtime,execution_mode:p.execution_mode,status:await projectStatus(p,async()=>(await inspect(p.id))?.State.Status??null)})));
  const activeBan=user.banned&&(user.bannedUntil===null||user.bannedUntil.getTime()>Date.now());
  return {...user,banned:activeBan,projects:projectList};
 }));
}

async function setRole(userId:string,role:'admin'|'user',key:string){
 return actionRunner.run(key,`role:${userId}:${role}`,async()=>{
  const [target]=await db.select({role:users.role}).from(users).where(eq(users.id,userId)).limit(1);
  if(!target)throw Object.assign(new Error('User not found'),{statusCode:404});
  const [{count}]=await sql`select count(*)::int as count from users where role='admin' and disabled=false and (banned=false or (banned_until is not null and banned_until<=now()))`;
  if(!roleChangeAllowed({currentRole:target.role,nextRole:role,adminCount:count}))throw Object.assign(new Error('Cannot demote the last active admin'),{statusCode:409});
  await db.update(users).set({role}).where(eq(users.id,userId));
  await db.insert(audit_logs).values({id:randomUUID(),user_id:null,action:`telegram.user.role:${userId}:${role}`});
  return {ok:true};
 });
}

async function pendingEvents(limit:number){
 const rows=await db.select({id:security_events.id,source:security_events.source,created_at:security_events.created_at}).from(security_events).where(isNull(security_events.delivered_at)).orderBy(security_events.created_at).limit(limit);
 const groups=new Map<string,{source:'host'|'skarbnik';windowStart:string;attemptCount:number;ids:string[]}>();
 for(const row of rows){
  if(row.source!=='host'&&row.source!=='skarbnik')continue;
  const start=new Date(Math.floor(row.created_at.getTime()/60000)*60000).toISOString();const key=`${row.source}:${start}`;
  const group=groups.get(key)??{source:row.source,windowStart:start,attemptCount:0,ids:[]};group.attemptCount++;group.ids.push(row.id);groups.set(key,group);
 }
 return [...groups.values()];
}

async function ackEvents(ids:string[]){
 const rows=await db.update(security_events).set({delivered_at:new Date()}).where(and(inArray(security_events.id,ids),isNull(security_events.delivered_at))).returning({id:security_events.id});
 return {acknowledged:rows.length};
}

const dependencies:BotApiDependencies={
 secret:config.TELEGRAM_INTERNAL_API_SECRET,
 listUsers,
 banUser:(id,until,reason,key)=>actionRunner.run(key,`ban:${id}:${until?.toISOString()??'permanent'}`,async()=>{
  const result=await applyBan(id,until,reason);
  await db.insert(audit_logs).values({id:randomUUID(),user_id:null,action:`telegram.user.ban:${id}:${result.failures.length?'partial':'complete'}`});
  return result;
 },result=>result.failures.length===0),
 unbanUser:(id,key)=>actionRunner.run(key,`unban:${id}`,async()=>{await liftBan(id);await db.insert(audit_logs).values({id:randomUUID(),user_id:null,action:`telegram.user.unban:${id}`});return {ok:true};}),
 setRole,
 status:async()=>{
  const [{users:userCount}]=await sql`select count(*)::int as users from users`;
  const [{projects:projectCount}]=await sql`select count(*)::int as projects from projects`;
  const [{lightweightRunning}]=await sql`select count(*)::int as "lightweightRunning" from projects where execution_mode='static' and status='running'`;
  const active=await docker.listContainers({filters:JSON.stringify({label:['zawertun.project'],status:['running']})});
  const running=active.filter(c=>!c.Names.some(name=>name.includes('sftp'))).length+lightweightRunning;
  return {users:userCount,projects:projectCount,running,stopped:Math.max(0,projectCount-running)};
 },
 pendingEvents,
 ackEvents
};

export const registerBotApi=(app:any)=>app.register(botApi,dependencies);
