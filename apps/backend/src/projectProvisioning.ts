import {eq,inArray} from 'drizzle-orm';
import {db,sql} from './db.js';
import {config} from './config.js';
import {ProjectRequestStore} from './projectRequests.js';
import {physicalCapacitySnapshot} from './projectRequestCore.js';
import {projects} from './schema.js';
import {storage} from './storage.js';
import {hasProjectContainer} from './projectLifecycle.js';
import {docker,nname,removeRuntime,exclusive} from './runtime.js';
import {stopNet2Ftp} from './net2ftp.js';

export async function removeProjectRuntime(id:string){
 await stopNet2Ftp(id);
 await removeRuntime(id);
 await docker.getContainer('zh-sftp-'+id).remove({force:true}).catch((error:any)=>{if(error.statusCode!==404)throw error;});
 const network=docker.getNetwork(nname(id));
 const info=await network.inspect().catch((error:any)=>{if(error.statusCode!==404)throw error;return null;});
 if(!info)return;
 for(const [container,endpoint] of Object.entries(info.Containers??{})){
  if(endpoint.Name==='zh-caddy'||endpoint.Name==='zh-mariadb')await network.disconnect({Container:container,Force:true});
 }
 await network.remove().catch((error:any)=>{if(error.statusCode!==404)throw error;});
}

export async function rollbackProvision(project:{id:string;execution_mode:string;status:string}){
 await db.update(projects).set({status:'provision_failed'}).where(eq(projects.id,project.id));
 if(hasProjectContainer(project))await removeProjectRuntime(project.id);
 await storage({op:'discard',id:project.id});
 const physical=physicalCapacitySnapshot(await storage({op:'host-usage'}).catch(()=>null));
 await new ProjectRequestStore(sql,{limits:{total:config.MAX_TOTAL_PROJECTS,static:config.MAX_STATIC_PROJECTS,php:config.MAX_PHP_PROJECTS},userStorageMb:config.USER_STORAGE_MB,projectStorageMb:config.PROJECT_STORAGE_MB}).finalizeFailedProvision(project.id,physical);
}

export function recoverProvisioning(onFailure:(projectId:string)=>void){
 return exclusive(async()=>{
  const pending=await db.select().from(projects).where(inArray(projects.status,['creating','provision_failed']));
  // A backend restart does not prove that earlier Docker/DB requests ended.
  // Replaying destructive cleanup by name could erase an already committed or
  // replaced project. Retain every ambiguous row/quota until independent
  // runtime/storage reconciliation; explicit user deletion is a separate action.
  for(const project of pending)onFailure(project.id);
 });
}
