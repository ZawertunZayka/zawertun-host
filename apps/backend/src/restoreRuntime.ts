import {stdin} from 'node:process';
import {resumeRestoredRuntime} from './restoreAdmission.js';
import {sftpPublicKey,restoredSftpKey} from './sftpConfiguration.js';
import {z} from 'zod';
import {db,migrate,sql,maria,decrypt,ensureAdminMariaDb} from './db.js';
import {databases,projects} from './schema.js';
import {hasProjectContainer} from './projectLifecycle.js';
import {packages} from './security.js';
import {cname,docker,createRuntime,setupSftp} from './runtime.js';
import {config} from './config.js';
import {storage} from './storage.js';

const publicKey=sftpPublicKey;
const manifestSchema=z.object({
 storageMode:z.enum(['project','account']).default('project'),
 images:z.array(z.object({id:z.uuid(),sizeMb:z.number().int().min(64).max(4096)})),
 containers:z.array(z.object({
  id:z.uuid(),
  type:z.enum(['app','sftp']),
  state:z.enum(['running','exited','created']),
  publicKey:publicKey.optional(),
 })),
});

async function readManifest(){
 let input='';
 stdin.setEncoding('utf8');
 for await(const chunk of stdin){
  input+=chunk;
  if(input.length>2*1024*1024)throw new Error('Migration metadata exceeds the maximum size');
 }
 return manifestSchema.parse(JSON.parse(input));
}

try{
 const manifest=await readManifest();
 if(manifest.storageMode!==config.STORAGE_MODE)throw new Error('Restore storage mode does not match the protected configuration');
 if(manifest.storageMode==='account'){
  const hello=await storage({op:'health'});
  if(hello.storage_mode!=='account'||hello.maintenance===true)throw new Error('Shared storage broker is not ready for runtime restore');
 }
 await migrate();
 const restoredDatabases=await db.select().from(databases);
 for(const database of restoredDatabases){
  if(database.db_name!==database.db_user||!/^p[0-9a-f]{12}x[a-z0-9]{6,16}$/.test(database.db_name)){
   throw new Error(`Invalid restored MariaDB identity: ${database.id}`);
  }
  const [schemas]=await maria.query('SELECT SCHEMA_NAME AS name FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME=?',[database.db_name]);
  if(!Array.isArray(schemas)||schemas.length!==1)throw new Error(`Restored MariaDB schema is missing: ${database.id}`);
  const password=decrypt(database.encrypted_password);
  await maria.query("CREATE USER IF NOT EXISTS ?@'%' IDENTIFIED BY ? WITH MAX_USER_CONNECTIONS 5 MAX_QUERIES_PER_HOUR 100000",[database.db_user,password]);
  await maria.query("ALTER USER ?@'%' IDENTIFIED BY ? WITH MAX_USER_CONNECTIONS 5 MAX_QUERIES_PER_HOUR 100000",[database.db_user,password]);
  await maria.query("GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, INDEX, ALTER, CREATE TEMPORARY TABLES, LOCK TABLES, EXECUTE, CREATE VIEW, SHOW VIEW, TRIGGER ON ??.* TO ?@'%'",[database.db_name,database.db_user]);
 }
 await ensureAdminMariaDb();
 const projectById=new Map((await db.select().from(projects)).map(project=>[project.id,project]));
 const sftpIds=manifest.containers.filter(container=>container.type==='sftp').map(container=>container.id);
 const sftpRows=sftpIds.length?await sql<{project_id:string;owner_id:string;state:string;applied_public_key:string|null;port:number|null}[]>`select project_id,owner_id,state,applied_public_key,port from project_sftp_configuration where project_id=any(${sftpIds}::uuid[])`:[];
 const savedSftp=new Map(sftpRows.map(row=>[row.project_id,row]));
 const imageById=new Map(manifest.images.map(image=>[image.id,image.sizeMb]));
 const containerNames=new Set<string>();
 const appIds=new Set(manifest.containers.filter(container=>container.type==='app').map(container=>container.id));
 const definitions=manifest.containers.map(container=>{
  const project=projectById.get(container.id);
  if(!project||!hasProjectContainer(project)||!imageById.has(container.id)){
   throw new Error(`Runtime does not belong to a restored Docker project: ${container.id}`);
  }
  const name=container.type+':'+container.id;
  if(containerNames.has(name))throw new Error(`Duplicate runtime: ${container.id}`);
  containerNames.add(name);
  if(container.type==='sftp'){
   if(!appIds.has(container.id)||!container.publicKey||!project.sftp_port||project.sftp_port>65535){
    throw new Error(`Incomplete SFTP configuration: ${container.id}`);
   }
   return {type:'sftp' as const,project,publicKey:restoredSftpKey(project,container.publicKey,savedSftp.get(project.id)),state:container.state};
  }
  z.enum(['static','php']).parse(project.runtime);
  return {type:'app' as const,project,packages:packages.parse(JSON.parse(project.packages)),state:container.state};
 });
 for(const project of projectById.values()){
  if(['creating','provision_failed','deleting'].includes(project.status)){
   throw new Error(`Project is in a transient lifecycle state: ${project.id}`);
  }
  if(imageById.get(project.id)!==project.storage_mb&&project.status!=='error'){
   throw new Error(`Project image missing or different size: ${project.id}`);
  }
  if(manifest.storageMode==='account'&&imageById.has(project.id)){
   const usage=await storage({op:'usage',id:project.id});
   if(usage.scope!=='account'||usage.account_id!==project.user_id||usage.total!==project.storage_mb*1024*1024||usage.allocated!==true){
    throw new Error('Shared project mount does not match the restored owner and quota');
   }
  }
  if(hasProjectContainer(project)&&['running','stopped'].includes(project.status)&&!appIds.has(project.id)){
   throw new Error(`Docker project runtime missing from the snapshot: ${project.id}`);
  }
 }
 for(const id of imageById.keys()){
  if(!projectById.has(id))throw new Error(`Orphan project image requires review: ${id}`);
 }
 const ports=definitions.filter(definition=>definition.type==='sftp').map(definition=>definition.project.sftp_port);
 if(new Set(ports).size!==ports.length)throw new Error('Duplicate SFTP ports in the source installation');
 // SFTP configuration may depend on the application network.
 for(const definition of definitions){
  if(definition.type==='app')await createRuntime(definition.project,definition.packages,{start:false,restore:true});
 }
 for(const definition of definitions){
  if(definition.type==='sftp')await setupSftp(definition.project,definition.publicKey,{start:false});
 }
 const running=definitions.filter(definition=>definition.state==='running');
 const starts=[...running.filter(definition=>definition.type==='app'),...running.filter(definition=>definition.type==='sftp')];
 const runtimeName=(definition:typeof starts[number])=>definition.type==='app'?cname(definition.project.id):'zh-sftp-'+definition.project.id;
 let resumed=0;
 try{
  // Every restored start passes through the runtime broker's host memory admission check.
  for(const definition of starts){
   if(await resumeRestoredRuntime(sql,{projectId:definition.project.id,ownerId:definition.project.user_id,state:definition.state,runtime:definition.project.runtime},()=>docker.getContainer(runtimeName(definition)).start()))resumed++;
  }
 }catch(error){
  for(const definition of starts){
   await docker.getContainer(runtimeName(definition)).stop({t:5}).catch((failure:{statusCode?:number})=>{
    if(failure.statusCode!==304)console.error('A restored runtime could not be stopped after admission failure');
   });
  }
  throw error;
 }
 console.log(`Recreated ${definitions.length} project containers; resumed ${resumed} eligible previously running containers; ${starts.length-resumed} remained stopped`);
}finally{
 await maria.end();
 await sql.end();
}
