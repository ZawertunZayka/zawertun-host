import {stdin} from 'node:process';
import {z} from 'zod';
import {db,migrate,sql} from './db.js';
import {projects} from './schema.js';
import {hasProjectContainer} from './projectLifecycle.js';
import {packages} from './security.js';
import {cname,docker,createRuntime,setupSftp} from './runtime.js';

const publicKey=z.string().max(2000).regex(/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/]+=*(?: [^\r\n]*)?$/);
const manifestSchema=z.object({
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
 await migrate();
 const projectById=new Map((await db.select().from(projects)).map(project=>[project.id,project]));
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
   return {type:'sftp' as const,project,publicKey:container.publicKey,state:container.state};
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
  if(definition.type==='app')await createRuntime(definition.project,definition.packages,{start:false});
 }
 for(const definition of definitions){
  if(definition.type==='sftp')await setupSftp(definition.project,definition.publicKey,{start:false});
 }
 const running=definitions.filter(definition=>definition.state==='running');
 const starts=[...running.filter(definition=>definition.type==='app'),...running.filter(definition=>definition.type==='sftp')]
  .map(definition=>definition.type==='app'?cname(definition.project.id):'zh-sftp-'+definition.project.id);
 try{
  // Every restored start passes through the runtime broker's host memory admission check.
  for(const name of starts)await docker.getContainer(name).start();
 }catch(error){
  for(const name of starts){
   await docker.getContainer(name).stop({t:5}).catch((failure:{statusCode?:number})=>{
    if(failure.statusCode!==304)console.error('A restored runtime could not be stopped after admission failure');
   });
  }
  throw error;
 }
 console.log(`Recreated ${definitions.length} project containers; resumed ${starts.length} previously running containers`);
}finally{
 await sql.end();
}
