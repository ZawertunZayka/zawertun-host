import {assertDatabaseSlot,createProjectDatabase} from './projectDatabase.js';
import {checkWordPressRequest,checkWordPressSpace,installWordPress,wordpressAdmission,wordpressInput} from './wordpress.js';
import {healthSnapshot} from './health.js';
import {sftpPublicKey} from './sftpConfiguration.js';
import {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {db,sql,maria,audit,encrypt,decrypt} from './db.js';
import {projects,databases,domains,users,sessions,project_members,audit_logs} from './schema.js';
import {and,desc,eq} from 'drizzle-orm';
import {randomUUID} from 'node:crypto';
import {verifyPassword} from './passwords.js';
import {owned,ownedForManagement,admin,fail,authenticatedUser} from './auth.js';
import {slug,packages,safePath,allowedOrigin,projectTerminalOptions} from './security.js';
import {storage} from './storage.js';
import {projectDiskReader} from './projectDiskUsage.js';
import {reserveProject,readProjectCapacity} from './projectCapacity.js';
import {config,net2FtpEnabled} from './config.js';
import {docker,cname,inspect,exclusive,createRuntime,reloadProxy,runningSlot,setupSftp,stopSftp} from './runtime.js';
import {removeProjectRuntime,rollbackProvision} from './projectProvisioning.js';
import {reconcileProvisioningFailure} from './projectProvisioningFailure.js';
import {finalizeProjectProvisioning,requireProvisionedFileMutation} from './projectProvisioningCompletion.js';
import {RuntimeConfigurationStore} from './runtimeConfiguration.js';
import {PassThrough} from 'node:stream';
import {normalizeExecutionMode} from './executionMode.js';
import {applyStaticProjectAction,hasProjectContainer,projectStatus,requireProjectContainer,withProjectContainer} from './projectLifecycle.js';
import {staticAdmission} from './staticAdmission.js';
import {serveStaticProjectFile} from './staticDelivery.js';
import {createStaticFileTransport,readStaticDeliveryMode} from './staticTransport.js';
import {registerProjectMembersApi,type ProjectMemberStore} from './projectMembersApi.js';
import {registerProjectRequestsApi} from './projectRequestsApi.js';
import {registerSupportWebApi} from './supportWebApi.js';
import {visibleProjectAccess} from './projectAccessPolicy.js';
import {managedTerminal,terminalBindingCurrent,type TerminalRuntime} from './managedTerminal.js';
import {terminalSession} from './terminalSession.js';
import {registerNet2ftpLogin} from './net2ftpLogin.js';
import {net2ftpInstance,ensureNet2Ftp,net2FtpAvailable,stopNet2Ftp} from './net2ftp.js';
import {applyBan,liftBan} from './accountAdminRuntime.js';
import {isUserBlocked} from './accountAccess.js';
import {presentActivity} from './activityFeed.js';
import {adminProjectSnapshots} from './adminProjectSnapshot.js';
const params=(req:any)=>req.params as {id:string};
const staticDeliveryMode=readStaticDeliveryMode(process.env);
const staticFileTransport=createStaticFileTransport(staticDeliveryMode);
const admitStatic=staticAdmission(staticDeliveryMode);
async function removeProjectData(p:any){
 await withProjectContainer(p,async()=>{
  await removeProjectRuntime(p.id);
 });
 for(const d of await db.select().from(databases).where(eq(databases.project_id,p.id))){await maria.query('DROP DATABASE IF EXISTS ??',[d.db_name]);await maria.query('DROP USER IF EXISTS ?@\'%\'',[d.db_user]);}
 await storage({op:'archive',id:p.id,archive_owner:p.user_id,archive_limit_mb:config.USER_STORAGE_MB});await db.delete(projects).where(eq(projects.id,p.id));
}
export async function routes(app:FastifyInstance,terminalRuntime?:TerminalRuntime){
 const projectCapacityLimits={total:config.MAX_TOTAL_PROJECTS,static:config.MAX_STATIC_PROJECTS,php:config.MAX_PHP_PROJECTS};
 registerProjectRequestsApi(app,sql,{limits:projectCapacityLimits,userStorageMb:config.USER_STORAGE_MB,projectStorageMb:config.PROJECT_STORAGE_MB});
 app.get('/api/capacity',async()=>readProjectCapacity(sql,projectCapacityLimits));
 app.get('/api/account/storage',async(req:any)=>{if(config.STORAGE_MODE!=='account')throw fail(409,'ACCOUNT_STORAGE_DISABLED');return storage({op:'account-usage',account:req.user.id});});
 const memberStore:ProjectMemberStore={
  findProject:async id=>{const [p]=await db.select({id:projects.id,user_id:projects.user_id}).from(projects).where(eq(projects.id,id)).limit(1);return p??null;},
  listMembers:async projectId=>db.select({project_id:project_members.project_id,user_id:users.id,username:users.username,permissions:project_members.permissions,created_at:project_members.created_at}).from(project_members).innerJoin(users,eq(project_members.user_id,users.id)).where(eq(project_members.project_id,projectId)),
  findAccount:async username=>{const [u]=await db.select({id:users.id,username:users.username,disabled:users.disabled}).from(users).where(eq(users.username,username)).limit(1);return u??null;},
  findMember:async(projectId,userId)=>{const [m]=await db.select({project_id:project_members.project_id,user_id:users.id,username:users.username,permissions:project_members.permissions,created_at:project_members.created_at}).from(project_members).innerJoin(users,eq(project_members.user_id,users.id)).where(and(eq(project_members.project_id,projectId),eq(project_members.user_id,userId))).limit(1);return m??null;},
  addMember:async(actorId,projectId,target,permissions)=>{
   const createdAt=new Date();
   await db.transaction(async tx=>{await tx.insert(project_members).values({project_id:projectId,user_id:target.id,permissions,created_at:createdAt,updated_at:createdAt});await tx.insert(audit_logs).values({id:randomUUID(),user_id:actorId,action:`project.member.add:${projectId}:${target.id}`});});
   return {project_id:projectId,user_id:target.id,username:target.username,permissions,created_at:createdAt};
  },
  updateMember:async(actorId,projectId,userId,permissions)=>db.transaction(async tx=>{
   const updatedAt=new Date(),rows=await tx.update(project_members).set({permissions,updated_at:updatedAt}).where(and(eq(project_members.project_id,projectId),eq(project_members.user_id,userId))).returning({project_id:project_members.project_id,user_id:project_members.user_id,permissions:project_members.permissions,created_at:project_members.created_at});
   if(!rows.length)return null;
   const [u]=await tx.select({username:users.username}).from(users).where(eq(users.id,userId)).limit(1);if(!u)return null;
   await tx.insert(audit_logs).values({id:randomUUID(),user_id:actorId,action:`project.member.permissions:${projectId}:${userId}`});
   return {...rows[0],username:u.username};
  }),
  removeMember:async(actorId,projectId,userId)=>db.transaction(async tx=>{
   const removed=await tx.delete(project_members).where(and(eq(project_members.project_id,projectId),eq(project_members.user_id,userId))).returning({user_id:project_members.user_id});
   if(!removed.length)return false;
   await tx.insert(audit_logs).values({id:randomUUID(),user_id:actorId,action:`project.member.remove:${projectId}:${userId}`});return true;
  })
 };
 registerProjectMembersApi(app,memberStore);
 registerSupportWebApi(app);
 app.get('/api/theme',async()=>{const [setting]=await sql`select value from platform_settings where key='seasonal_theme'`;const value=setting?.value;return {seasonalTheme:value==='halloween'||value==='new-year'?value:'default'};});
 app.get('/api/me/activity',async(req:any)=>{
  const rows=await db.select({id:audit_logs.id,action:audit_logs.action,created_at:audit_logs.created_at}).from(audit_logs).where(eq(audit_logs.user_id,req.user.id)).orderBy(desc(audit_logs.created_at)).limit(80);
  const ownedRows=await db.select({id:projects.id,name:projects.name}).from(projects).where(eq(projects.user_id,req.user.id));
  const sharedRows=await db.select({id:projects.id,name:projects.name}).from(project_members).innerJoin(projects,eq(project_members.project_id,projects.id)).where(eq(project_members.user_id,req.user.id));
  const accessibleProjects=new Map([...ownedRows,...sharedRows].map(p=>[p.id,p.name]));
  return {activity:presentActivity(rows,new Set(accessibleProjects.keys())).slice(0,20).map(event=>({...event,project:event.project_id?accessibleProjects.get(event.project_id)??null:null}))};
 });
 app.route({method:['GET','HEAD'],url:'/_public/:id/*',config:{rateLimit:{max:6000,timeWindow:'1 minute'}},handler:async(req:any,reply:any)=>{
  const parsed=z.uuid().safeParse(params(req).id);if(!parsed.success)return reply.code(404).send();
  const id=parsed.data;
  const requestPath=String(req.raw.url??'').split('?',1)[0],prefix=`/_public/${id}`;
  if(requestPath!==prefix&&!requestPath.startsWith(prefix+'/'))return reply.code(404).send();
  return admitStatic(id.toLowerCase(),async()=>{
   if(reply.raw.destroyed)return;
   const [row]=await db.select({
    id:projects.id,slug:projects.slug,runtime:projects.runtime,execution_mode:projects.execution_mode,
    status:projects.status,disabled:users.disabled,banned:users.banned,bannedUntil:users.banned_until,
   }).from(projects).innerJoin(users,eq(projects.user_id,users.id)).where(eq(projects.id,id)).limit(1);
   const project=row?{...row,ownerBlocked:isUserBlocked(row)}:null;
   return serveStaticProjectFile(project,req.headers.host,requestPath.slice(prefix.length)||'/',config.BASE_DOMAIN,staticFileTransport,reply,req.method==='HEAD'?'HEAD':'GET',req.headers);
  },()=>reply.header('Retry-After','1').header('Cache-Control','no-store').code(503).send('Serwer jest zajęty. Spróbuj ponownie za chwilę.'));
 }});
 app.get('/api/health',async(req,reply)=>{
  const snapshot=await healthSnapshot();
  const {checkedAt,...services}=snapshot;
  if(Object.values(services).some(value=>value!=='ok'))reply.code(503);
  return services;
 });
 app.get('/api/projects',async(req:any)=>{
  const ownedRows=await db.select().from(projects).where(eq(projects.user_id,req.user.id));
  const sharedRows=await db.select({project:projects,permissions:project_members.permissions}).from(project_members).innerJoin(projects,eq(project_members.project_id,projects.id)).where(eq(project_members.user_id,req.user.id));
  const visible=visibleProjectAccess(ownedRows,sharedRows,req.user.id,req.user.role);
  const diskUsage=projectDiskReader({actorId:req.user.id,role:req.user.role,mode:config.STORAGE_MODE,request:storage});
  const snapshots=[];
  for(const {project:p,isOwner,permissions} of visible)snapshots.push(({...p,is_owner:isOwner,permissions,status:await projectStatus(p,async()=>(await inspect(p.id))?.State.Status??null),hostname:`${p.slug}.${config.BASE_DOMAIN}`,disk:await diskUsage(p)}));
  return snapshots;
 });
 app.delete('/api/me',{config:{rateLimit:{max:3,timeWindow:'1 hour',hook:'preHandler'}}},async(req:any,reply)=>exclusive(async()=>{
  const body=z.object({password:z.string().min(12).max(128),confirmation:z.string().min(3).max(24)}).parse(req.body);
  if(body.confirmation!==req.user.username)throw fail(400,'ACCOUNT_CONFIRMATION_MISMATCH');
  const [account]=await db.select({password_hash:users.password_hash}).from(users).where(eq(users.id,req.user.id)).limit(1);
  if(!account||!await verifyPassword(account.password_hash,body.password))throw fail(401,'ACCOUNT_PASSWORD_INVALID');
  if(req.user.role==='admin'){
   const [{count}]=await sql`select count(*)::int as count from users where role='admin' and disabled=false`;
   if(count<=1)throw fail(409,'LAST_ADMIN_ACCOUNT');
  }
  const ownedProjects=await db.select().from(projects).where(eq(projects.user_id,req.user.id));
  if(ownedProjects.length){await db.update(projects).set({status:'deleting'}).where(eq(projects.user_id,req.user.id));await reloadProxy();
   for(const project of ownedProjects)await removeProjectData(project);
   await reloadProxy();
  }
  if(config.STORAGE_MODE==='account')await storage({op:'account-release',account:req.user.id});
  await db.transaction(async tx=>{
   await tx.update(audit_logs).set({user_id:null}).where(eq(audit_logs.user_id,req.user.id));
   await tx.insert(audit_logs).values({id:randomUUID(),user_id:null,action:'account.self_delete'});
   await tx.delete(sessions).where(eq(sessions.user_id,req.user.id));
   await tx.delete(users).where(eq(users.id,req.user.id));
  });
  reply.clearCookie('__Host-zh',{path:'/',secure:true,httpOnly:true,sameSite:'strict'});return {ok:true};
 }));
 const admitTemplate=wordpressAdmission();
 app.post('/api/projects',async(req:any,reply)=>admitTemplate(req.body?.wordpress!==undefined,()=>exclusive(async()=>{
  const input=z.object({name:z.string().min(1).max(60),slug,runtime:z.enum(['static','php']),execution_mode:z.unknown().optional(),capacity_request_id:z.uuid().optional(),wordpress:wordpressInput.optional()}).parse(req.body);
  const {execution_mode:modeInput,capacity_request_id,wordpress,...b}=input;const execution_mode=normalizeExecutionMode(b.runtime,modeInput);
  if(wordpress){
   checkWordPressRequest(config.WORDPRESS_ENABLED==='true',b.runtime,execution_mode,b.name);
   const image=await docker.getImage('zawertun/php:local').inspect();
   if(image.Config?.Labels?.['zawertun.wordpress']!=='true')throw fail(409,'WORDPRESS_DISABLED');
   await assertDatabaseSlot(sql,req.user.id,config.MAX_DATABASES);
  }
  const p=await reserveProject(sql,{ownerId:req.user.id,name:b.name,slug:b.slug,runtime:b.runtime,executionMode:execution_mode,memoryMb:config.PROJECT_MEMORY_MB,userStorageMb:config.USER_STORAGE_MB,projectStorageMb:config.PROJECT_STORAGE_MB,capacityRequestId:capacity_request_id},projectCapacityLimits);
  if(p.reservation_replay&&wordpress)throw fail(409,'PROJECT_REQUEST_MISMATCH');
  if(p.reservation_replay){const {reservation_replay,...result}=p;reply.code(200);return result;}
  const phase={runtimeConfirmed:false,finalizationAttempted:false};
  try{
   await withProjectContainer(p,()=>runningSlot());
   await storage({op:'allocate',id:p.id,size:p.storage_mb});
   if(wordpress)checkWordPressSpace(await storage({op:'usage',id:p.id}));
   else await storage({op:'write',id:p.id,path:b.runtime==='php'?'index.php':'index.html',content:b.runtime==='php'?'<?php echo "Zawertun Host works!"; ?>':'<!doctype html><title>Zawertun Host</title><h1>Zawertun Host works!</h1>'});
   await withProjectContainer(p,async()=>{
    const containerId=await createRuntime(p);
    phase.runtimeConfirmed=true;
    if(!wordpress)return;
    const container=docker.getContainer(containerId);
    try{
     const credentials=await createProjectDatabase(sql,maria,encrypt,p,config.MAX_DATABASES,true);
     await installWordPress(container,{...credentials,login:wordpress.login,adminPassword:wordpress.password,
      email:wordpress.email,title:p.name,hostname:p.slug+'.'+config.BASE_DOMAIN});
    }catch(error){
     // Stop only this immutable, newly approved container. Keep its files and
     // registered DB private and recoverable even after an uncertain ACK.
     await container.stop({t:5}).catch(()=>req.log.error({projectId:p.id},'WordPress stop pending'));
     await sql`update projects set status='provision_failed' where id=${p.id} and user_id=${p.user_id} and container_id=${containerId} and status='creating'`.catch(()=>{});
     throw error;
    }
   });
   phase.finalizationAttempted=true;
   await finalizeProjectProvisioning(sql,p,`${p.slug}.${config.BASE_DOMAIN}`);
   await reloadProxy();
  }catch(error){
   await reconcileProvisioningFailure(phase,error,{
    rollback:()=>rollbackProvision(p),reconcileProxy:()=>reloadProxy(),
    cleanupPending:()=>req.log.error({projectId:p.id},'Project provisioning cleanup pending'),
    proxyPending:()=>req.log.error({projectId:p.id},'Proxy reconciliation pending'),
    preserved:()=>req.log.warn({projectId:p.id},'Provisioning outcome retained for independent reconciliation')
   });
   throw error;
  }
  p.status='running';
  if(wordpress)await audit(req.user.id,`wordpress.install:${p.id}`).catch(()=>req.log.error({projectId:p.id},'WordPress audit pending'));
  await audit(req.user.id,`project.create:${p.id}`).catch(()=>req.log.error({projectId:p.id},'Project creation audit could not be recorded'));
  reply.code(201);return p;
 }),()=>reply.header('Retry-After','15').code(503).send({error:'WORDPRESS_BUSY'})));
 app.get('/api/projects/:id',async(req:any)=>{const p=await owned(req);return {...p,...req.projectAccess,net2ftp_enabled:net2FtpEnabled,status:await projectStatus(p,async()=>(await inspect(p.id))?.State.Status??null),hostname:`${p.slug}.${config.BASE_DOMAIN}`,disk:config.STORAGE_MODE==='account'&&p.user_id!==req.user.id&&req.user.role!=='admin'?null:await storage({op:'usage',id:p.id}).catch(()=>null)};});
 for(const action of ['start','stop','restart'] as const)app.post(`/api/projects/:id/${action}`,async(req:any)=>exclusive(async()=>{
  const p=await owned(req,'project_control');
  if(await applyStaticProjectAction(p,action,{updateStatus:async status=>{await db.update(projects).set({status}).where(eq(projects.id,p.id));},reloadProxy})){await audit(req.user.id,`project.${action}:${p.id}`);return {ok:true};}
  await new RuntimeConfigurationStore(sql).assertApplied(p.id,p.user_id,{allowBlockedStop:action==='stop'});
  const c=docker.getContainer(cname(p.id));const state=await inspect(p.id);
  if(action!=='stop'&&!state?.State.Running)await runningSlot();
  let proxyChanged=false;
  if(action==='stop'){proxyChanged=await stopNet2Ftp(p.id);if(state?.State.Running)await c.stop({t:5});await stopSftp(p.id);}
  else if(action==='start'){if(!state?.State.Running)await c.start();await docker.getContainer('zh-sftp-'+p.id).start().catch((e:any)=>{if(![304,404].includes(e.statusCode))throw e});}
  else {await c.restart({t:5});await docker.getContainer('zh-sftp-'+p.id).start().catch((e:any)=>{if(![304,404].includes(e.statusCode))throw e});}
  await db.update(projects).set({status:action==='stop'?'stopped':'running'}).where(eq(projects.id,p.id));if(proxyChanged)await reloadProxy();await audit(req.user.id,`project.${action}:${p.id}`);return {ok:true};
 }));
 app.delete('/api/projects/:id',async(req:any)=>exclusive(async()=>{
  const p=await ownedForManagement(req);await db.update(projects).set({status:'deleting'}).where(eq(projects.id,p.id));await reloadProxy();
  await removeProjectData(p);await reloadProxy();await audit(req.user.id,`project.delete:${p.id}`);return {ok:true};
 }));
 app.get('/api/projects/:id/logs',async(req:any)=>{
  const p=await owned(req,'logs');requireProjectContainer(p);const log=await docker.getContainer(cname(p.id)).logs({stdout:true,stderr:true,tail:200,timestamps:true});
  const b=Buffer.isBuffer(log)?log:Buffer.from(log as any);let content='';for(let i=0;i+8<=b.length;){const size=b.readUInt32BE(i+4);if(i+8+size>b.length)break;content+=b.subarray(i+8,i+8+size).toString();i+=8+size;}return {logs:content.slice(-131072)};
 });
 app.get('/api/projects/:id/files',async(req:any)=>{const p=await owned(req,'files');const path=safePath(req.query.path??'');const format=z.enum(['utf8','base64']).parse(req.query.format??'utf8');return storage({id:p.id,op:req.query.read==='1'?'read':'list',path,format});});
 app.post('/api/projects/:id/files',{bodyLimit:29*1024*1024},async(req:any)=>{const p=await owned(req,'files');requireProvisionedFileMutation(p);const b=z.object({op:z.enum(['write','mkdir','rename','extract']),path:z.string(),to:z.string().optional(),content:z.string().max(20*1024*1024).optional(),base64:z.string().max(28*1024*1024).optional()}).parse(req.body);safePath(b.path);if(b.to)safePath(b.to);return storage({id:p.id,...b});});
 app.delete('/api/projects/:id/files',async(req:any)=>{const p=await owned(req,'files');requireProvisionedFileMutation(p);return storage({id:p.id,op:'delete',path:safePath(req.query.path)});});
 app.get('/api/projects/:id/database',async(req:any)=>{const p=await owned(req,'databases');requireProjectContainer(p);if(req.query?.summary==='1'){const [{count}]=await sql`select count(*)::int as count from databases where project_id=${p.id}`;return {count};}return (await db.select().from(databases).where(eq(databases.project_id,p.id))).map(d=>({id:d.id,db_name:d.db_name,db_user:d.db_user,password:decrypt(d.encrypted_password),host:'database',port:3306,phpmyadmin:`https://db.${config.BASE_DOMAIN}`}));});
 app.post('/api/projects/:id/database',async(req:any,reply)=>exclusive(async()=>{
  const p=await owned(req,'databases');requireProjectContainer(p);
  await createProjectDatabase(sql,maria,encrypt,p,config.MAX_DATABASES);
  await audit(req.user.id,`database.create:${p.id}`);reply.code(201);return {ok:true};
 }));
 app.post('/api/projects/:id/packages',async(req:any)=>exclusive(async()=>{
  const p=await owned(req,'project_control');requireProjectContainer(p);await new RuntimeConfigurationStore(sql).assertApplied(p.id,p.user_id);const b=z.object({packages}).parse(req.body);const start=p.status==='running',state=await inspect(p.id);if(start&&!state?.State.Running)await runningSlot();
  const {imageFor}=await import('./runtime.js');await imageFor(p.runtime,b.packages);await createRuntime(p,b.packages,{start,restore:false,replaceExisting:true});await db.update(projects).set({packages:JSON.stringify(b.packages)}).where(eq(projects.id,p.id));await audit(req.user.id,`packages.rebuild:${p.id}`);return {ok:true};
 }));
 app.post('/api/projects/:id/sftp',async(req:any)=>exclusive(async()=>{const p=await owned(req,'sftp');requireProjectContainer(p);await new RuntimeConfigurationStore(sql).assertApplied(p.id,p.user_id);if(!(await inspect(p.id))?.State.Running)throw fail(409,'Start the project first');const b=z.object({publicKey:sftpPublicKey}).parse(req.body);const result=await setupSftp(p,b.publicKey);await audit(req.user.id,`sftp.key:${p.id}`);return result;}));
 if(net2FtpEnabled)registerNet2ftpLogin(app,{
  connection:sql,origins:[config.PANEL_ORIGIN,config.LOCAL_ORIGIN],
  start:(id,owner)=>exclusive(async()=>{
   const [project]=await sql`select * from projects where id=${id} and user_id=${owner}`;
   if(!net2FtpAvailable(project)||!(await inspect(id))?.State.Running)throw fail(409,'NET2FTP_NOT_RUNNING');
   await ensureNet2Ftp(project,{maxRunning:config.NET2FTP_MAX_RUNNING});
   await reloadProxy();
  }),
  running:async id=>(await inspect(id))?.State.Running?net2ftpInstance(id):null,
 });
 app.post('/api/projects/:id/net2ftp',{config:{rateLimit:{max:4,timeWindow:'1 minute'}},handler:async(req:any,reply)=>exclusive(async()=>{const p=await owned(req,'sftp');if(!net2FtpEnabled)return reply.code(503).send({error:'NET2FTP_UNAVAILABLE'});requireProjectContainer(p);if(!net2FtpAvailable(p)||!(await inspect(p.id))?.State.Running)throw fail(409,'Net2FTP requires a running PHP project');const result=await ensureNet2Ftp(p,{maxRunning:config.NET2FTP_MAX_RUNNING});await reloadProxy();await audit(req.user.id,`net2ftp.start:${p.id}`);return result;})});
 app.delete('/api/projects/:id/net2ftp',async(req:any)=>exclusive(async()=>{const p=await owned(req,'sftp');await stopNet2Ftp(p.id);await reloadProxy();await audit(req.user.id,`net2ftp.stop:${p.id}`);return {ok:true};}));
 app.get('/api/projects/:id/net2ftp/authorize',async(req:any,reply)=>{const p=await owned(req,'sftp');if(!net2FtpEnabled)return reply.code(503).send({error:'NET2FTP_UNAVAILABLE'});if(!net2FtpAvailable(p)||!(await inspect(p.id))?.State.Running)return reply.code(404).send();const runtime=await docker.getContainer(`zh-n2f-${p.id}`).inspect().catch(()=>null);if(!runtime?.State?.Running||runtime.Config?.Labels?.['zawertun.project']!==p.id||runtime.Config?.Labels?.['zawertun.net2ftp']!=='app')return reply.code(404).send();return reply.code(204).send();});
 app.get('/api/projects/:id/terminal',{websocket:true,preValidation:async(req:any)=>{if(!allowedOrigin(req.headers.origin,[config.PANEL_ORIGIN,config.LOCAL_ORIGIN]))throw fail(403,'Invalid origin');const p=await owned(req,'terminal');requireProjectContainer(p);await new RuntimeConfigurationStore(sql).assertApplied(p.id,p.user_id);}},(ws,req:any)=>{
  let initial:Awaited<ReturnType<typeof owned>>|undefined;
  const actor={id:req.user.id,role:req.user.role};
  const authorize=async()=>{
   const current=await authenticatedUser(req.cookies['__Host-zh']??'');
   if(!current||actor.id!==current.id||actor.role!==current.role)throw fail(403,'Session expired');
   const p=await owned({params:req.params,user:current},'terminal');
   if(initial&&!terminalBindingCurrent(actor,current,initial,p))throw fail(403,'Project changed');
   requireProjectContainer(p);
   return p;
  };
  void terminalSession(ws,{
   authorize,
   prepare:async signal=>{
    const p=await authorize();
    initial=p;
    await new RuntimeConfigurationStore(sql).assertApplied(p.id,p.user_id);
    signal.throwIfAborted();
    const opened=async()=>{await audit(actor.id,`terminal.open:${p.id}`);};
    if(terminalRuntime)return managedTerminal(terminalRuntime,{project:p.id,owner:p.user_id},signal,authorize,opened);
    const c=docker.getContainer(cname(p.id));
    if(!(await c.inspect()).State.Running)throw Error('Project is stopped');
    signal.throwIfAborted();
    const exec=await c.exec({...projectTerminalOptions(p.slug),abortSignal:signal});
    return {
     start:()=>exec.start({hijack:true,stdin:true,Tty:true}),
     resize:size=>exec.resize(size),
     audit:opened,
    };
   },
  });
 });
 app.put('/api/admin/theme',async(req:any)=>{admin(req);const {seasonalTheme}=z.object({seasonalTheme:z.enum(['default','halloween','new-year'])}).parse(req.body);await sql`insert into platform_settings(key,value) values('seasonal_theme',${seasonalTheme}) on conflict(key) do update set value=excluded.value,updated_at=now()`;await audit(req.user.id,`platform.theme:${seasonalTheme}`);return {ok:true,seasonalTheme};});
 app.get('/api/admin',async(req:any)=>{admin(req);const us=await db.select({id:users.id,username:users.username,email:users.email,role:users.role,disabled:users.disabled,banned:users.banned,banned_until:users.banned_until,ban_reason:users.ban_reason,supporter:users.supporter,supporter_since:users.supporter_since,max_projects:users.max_projects}).from(users);const ps=await db.select().from(projects);const counts=await sql`select user_id,count(*)::int as count from projects group by user_id`;const countByUser=new Map(counts.map((x:any)=>[x.user_id,x.count]));const userRows=us.map(u=>({...u,project_count:countByUser.get(u.id)||0}));const ds=await db.select({id:databases.id,project_id:databases.project_id,db_name:databases.db_name,db_user:databases.db_user,created_at:databases.created_at,project_name:projects.name,project_slug:projects.slug,owner_id:users.id,owner_username:users.username}).from(databases).innerJoin(projects,eq(databases.project_id,projects.id)).innerJoin(users,eq(projects.user_id,users.id));const info=await docker.info();return {users:userRows,projects:await adminProjectSnapshots(ps,async p=>({...p,status:await projectStatus(p,async()=>(await inspect(p.id))?.State.Status??null),hostname:`${p.slug}.${config.BASE_DOMAIN}`,disk:await storage({op:'usage',id:p.id}).catch(()=>null)})),databases:ds,host:{cpus:info.NCPU,memory:info.MemTotal,containersRunning:info.ContainersRunning,...await storage({op:"host-usage"})},quotas:{maxProjects:config.STORAGE_MODE==='account'?config.MAX_PROJECTS:100,memory:config.PROJECT_MEMORY_MB,cpu:config.PROJECT_CPU,storage:config.PROJECT_STORAGE_MB,userStorage:config.USER_STORAGE_MB,maxRunning:config.MAX_RUNNING}};});
 app.post('/api/admin/users/:id/supporter',async(req:any)=>{admin(req);const id=z.uuid().parse(params(req).id),{enabled}=z.object({enabled:z.boolean()}).parse(req.body);const [target]=await db.select({id:users.id}).from(users).where(eq(users.id,id)).limit(1);if(!target)throw fail(404,'User not found');await db.update(users).set({supporter:enabled,supporter_since:enabled?new Date():null}).where(eq(users.id,id));await audit(req.user.id,`user.supporter.${enabled?'grant':'revoke'}:${id}`);return {ok:true,supporter:enabled};});
 app.get('/api/admin/audit',async(req:any)=>{admin(req);const limit=z.coerce.number().int().min(1).max(100).catch(50).parse(req.query?.limit);return db.select({id:audit_logs.id,action:audit_logs.action,created_at:audit_logs.created_at,user_id:audit_logs.user_id,username:users.username}).from(audit_logs).leftJoin(users,eq(audit_logs.user_id,users.id)).orderBy(desc(audit_logs.created_at)).limit(limit);});
 app.get('/api/admin/phpmyadmin',async(req:any)=>{admin(req);return {url:`https://db.${config.BASE_DOMAIN}`,username:'zh_admin',password:config.ADMIN_DB_PASSWORD,scope:'Bazy danych projektów, bez uprawnień globalnych MariaDB.'};});
 app.get('/api/admin/postgres',async(req:any)=>{admin(req);return {url:`https://pgadmin.${config.BASE_DOMAIN}`,server:'postgres',database:'zawertun',username:'zh_pgadmin',password:config.PG_ADMIN_PASSWORD,scope:'Baza PostgreSQL platformy zawertun; bez uprawnień superusera.'};});
 const ensureNotLastAdmin=async(target:any,willBlock:boolean)=>{if(target?.role!=='admin'||!willBlock)return;const [{count}]=await sql`select count(*)::int as count from users where role='admin' and disabled=false and (banned=false or (banned_until is not null and banned_until<=now()))`;if(count<=1)throw fail(409,'LAST_ADMIN_ACCOUNT');};
 app.patch('/api/admin/users/:id',async(req:any)=>exclusive(async()=>{admin(req);const id=z.uuid().parse(params(req).id);if(id===req.user.id)throw fail(400,'Cannot change your own account');const b=z.object({disabled:z.boolean().optional(),max_projects:z.number().int().min(0).max(config.STORAGE_MODE==='account'?config.MAX_PROJECTS:100).optional()}).parse(req.body);const [target]=await db.select({id:users.id,role:users.role}).from(users).where(eq(users.id,id)).limit(1);if(!target)throw fail(404,'User not found');await ensureNotLastAdmin(target,b.disabled===true);await db.update(users).set(b).where(eq(users.id,id));if(b.disabled){await db.delete(sessions).where(eq(sessions.user_id,id));let proxyChanged=false;for(const p of await db.select().from(projects).where(eq(projects.user_id,id))){if(hasProjectContainer(p)){await stopNet2Ftp(p.id);await docker.getContainer(cname(p.id)).stop({t:3}).catch(()=>{});await stopSftp(p.id);await db.update(projects).set({status:'stopped'}).where(eq(projects.id,p.id));proxyChanged=true;}else if(p.status==='running'){await db.update(projects).set({status:'stopped'}).where(eq(projects.id,p.id));proxyChanged=true;}}if(proxyChanged)await reloadProxy();}await audit(req.user.id,`user.update:${id}`);return {ok:true};}));
 app.post('/api/admin/users/:id/ban',async(req:any)=>{admin(req);const id=z.uuid().parse(params(req).id);if(id===req.user.id)throw fail(400,'Cannot ban your own account');const b=z.object({hours:z.union([z.literal(0),z.literal(1),z.literal(24),z.literal(168)]),reason:z.string().trim().max(240).optional()}).parse(req.body);const [target]=await db.select({id:users.id,role:users.role}).from(users).where(eq(users.id,id)).limit(1);if(!target)throw fail(404,'User not found');if(target.role==='admin')throw fail(409,'Administrator accounts cannot be banned');const until=b.hours===0?null:new Date(Date.now()+b.hours*3600000);const result=await applyBan(id,until,b.reason);await audit(req.user.id,`user.ban:${id}:${b.hours===0?'permanent':b.hours+'h'}`);return {ok:true,...result};});
 app.delete('/api/admin/users/:id/ban',async(req:any)=>{admin(req);const id=z.uuid().parse(params(req).id);if(id===req.user.id)throw fail(400,'Cannot unban your own account');await liftBan(id);await audit(req.user.id,`user.unban:${id}`);return {ok:true};});
}
