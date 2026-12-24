import type Docker from 'dockerode';
import {z} from 'zod';
import type {RuntimeConfigurationStore,RuntimeRecipe} from './runtimeConfiguration.js';
import {packages} from './security.js';

type Container={id:string;start():Promise<unknown>;inspect():Promise<Docker.ContainerInspectInfo>;remove(options:{force:boolean}):Promise<unknown>};
type Network={Id:string;Name:string;Driver:string;Internal:boolean;Options?:Record<string,string>;Labels?:Record<string,string>};
type Client={
 getImage(name:string):{inspect():Promise<{Id:string}>};
 getNetwork(name:string):{inspect():Promise<Network>;connect(options:{Container:string;EndpointConfig:{Aliases:string[]}}):Promise<unknown>};
 createNetwork(options:Docker.NetworkCreateOptions):Promise<unknown>;
 getContainer(id:string):{inspect():Promise<Docker.ContainerInspectInfo>;remove(options:{force:boolean}):Promise<unknown>};
 createContainer(options:Docker.ContainerCreateOptions):Promise<Container>;
};
type Store=Pick<RuntimeConfigurationStore,'begin'|'complete'|'uncertain'>;
type Project={id:string;user_id:string;runtime:string;slug:string;memory_mb:number};
const uuid=z.uuid().refine(value=>value===value.toLowerCase()&&value!=='00000000-0000-0000-0000-000000000000');
const input=z.object({id:uuid,user_id:uuid,runtime:z.enum(['php','static']),slug:z.string().regex(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/),memory_mb:z.number().int().min(32).max(4096)});
const image=/^sha256:[0-9a-f]{64}$/;
const identifier=/^[0-9a-f]{64}$/;
const knownConfigurationCodes=new Set(['RUNTIME_CONFIGURATION_INVALID','RUNTIME_CONFIGURATION_NOT_FOUND','RUNTIME_CONFIGURATION_PROJECT_STATE','RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED','RUNTIME_CONFIGURATION_DRIFT','RUNTIME_CONFIGURATION_CONFLICT','RUNTIME_CONFIGURATION_NEEDS_RECOVERY']);
function failure(statusCode:number,code:string){return Object.assign(new Error(code),{statusCode,code});}
export function networkMatches(network:Network,name:string,projectId:string){
 return identifier.test(network.Id)&&network.Name===name&&network.Driver==='bridge'&&network.Internal===true
  &&network.Labels?.['zawertun.project']===projectId
  &&network.Options?.['com.docker.network.bridge.name']==='zh'+projectId.replaceAll('-','').slice(0,10);
}

/** Actual legacy PHP/static Docker provisioning. Dependencies are fixed by
 * runtime.ts. Approved image/network pins are resolved before the pending claim;
 * inspected container metadata never becomes expected policy. The existing
 * restart policy is retained until a separately authorized writer handoff.
 * Stopped provisioning is ordinary admission unless the operator restore path
 * explicitly supplies restore=true; that mode can never request a start. */
export async function provisionProjectRuntime(
 project:Project,requestedPackages:string[],{start=true,restore=false,replaceExisting=false}:{start?:boolean;restore?:boolean;replaceExisting?:boolean},
 {docker,configurations,imageFor,nanoCpus,pidsLimit,logConfig,settle=()=>new Promise<void>(resolve=>setTimeout(resolve,800))}:{
  docker:Client;configurations:Store;imageFor:(runtime:string,packages:string[])=>Promise<string>;
  nanoCpus:number;pidsLimit:number;logConfig:{Type:string;Config:Record<string,string>};settle?:()=>Promise<void>;
 },
){
 const parsed=input.safeParse(project),parsedPackages=packages.safeParse(requestedPackages);
 if(!parsed.success||!parsedPackages.success||typeof start!=='boolean'||typeof restore!=='boolean'||typeof replaceExisting!=='boolean'||(restore&&start)||!Number.isSafeInteger(nanoCpus)||nanoCpus<50_000_000||nanoCpus>4_000_000_000||!Number.isInteger(pidsLimit)||pidsLimit<8||pidsLimit>512){
  throw failure(400,'RUNTIME_CONFIGURATION_INVALID');
 }
 const p=parsed.data,name='zh-net-'+p.id,containerName='zh-p-'+p.id;
 let approved:{Id:string},network:Network,reference:string,networkMutationAttempted=false;
 try{
  reference=await imageFor(p.runtime,parsedPackages.data);
  if(!new RegExp(`^zawertun/${p.runtime}:(local|pkg-[0-9a-f]{16})$`).test(reference))throw new Error();
  approved=await docker.getImage(reference).inspect();
  if(!image.test(approved.Id))throw new Error();
  try{network=await docker.getNetwork(name).inspect();}
  catch(error){
   if((error as {statusCode?:number})?.statusCode!==404)throw error;
   networkMutationAttempted=true;
   await docker.createNetwork({Name:name,Internal:true,CheckDuplicate:true,Options:{'com.docker.network.bridge.name':'zh'+p.id.replaceAll('-','').slice(0,10)},Labels:{'zawertun.project':p.id}});
   network=await docker.getNetwork(name).inspect();
  }
  if(!networkMatches(network,name,p.id))throw new Error();
  for(const infrastructure of ['zh-caddy','zh-mariadb']){
   networkMutationAttempted=true;
   try{await docker.getNetwork(name).connect({Container:infrastructure,EndpointConfig:{Aliases:infrastructure==='zh-mariadb'?['database']:[]}});}
   catch(error){if(!String((error as {message?:string})?.message).includes('already exists'))throw error;}
  }
  const fresh=await docker.getNetwork(name).inspect();
  if(!networkMatches(fresh,name,p.id)||fresh.Id!==network.Id)throw new Error();
 }catch{throw failure(503,networkMutationAttempted?'RUNTIME_CONFIGURATION_UNCERTAIN':'PROJECT_RUNTIME_POLICY_UNAVAILABLE');}
 const recipe:RuntimeRecipe={runtime:p.runtime,slug:p.slug,memoryMb:p.memory_mb,nanoCpus,pidsLimit,imageId:approved.Id,networkId:network.Id};
 let operation:{generation:string;previousContainerId:string|null};
 try{operation=await configurations.begin(p.id,p.user_id,recipe,{restore,start});}
 catch(error){
  const code=(error as {code?:string})?.code;
  if(code&&knownConfigurationCodes.has(code))throw failure(code==='RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED'?403:409,code);
  throw failure(503,'RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN');
 }
 let created:Container|undefined,ownedCreated=false,completing=false;
 try{
  if(replaceExisting&&operation.previousContainerId!==null){
   const previousId=operation.previousContainerId;
   if(!identifier.test(previousId))throw failure(503,'PROJECT_RUNTIME_POLICY_DRIFT');
   // Only the fresh locked claim can identify a runtime to replace. Never
   // resolve by its reusable name, and never fall back to a name after 404.
   const previous=docker.getContainer(previousId);
   let info:Docker.ContainerInspectInfo|undefined;
   try{info=await previous.inspect();}
   catch(error){if((error as {statusCode?:number})?.statusCode!==404)throw error;}
   if(info){
    if(info.Id!==previousId||info.Name!=='/'+containerName
      ||info.Config?.Labels?.['zawertun.project']!==p.id||info.Config?.Labels?.['zawertun.owner']!==p.user_id){
     throw failure(503,'PROJECT_RUNTIME_POLICY_DRIFT');
    }
    await previous.remove({force:true}).catch(error=>{if((error as {statusCode?:number})?.statusCode!==404)throw error;});
   }
  }
  created=await docker.createContainer({name:containerName,Image:approved.Id,Hostname:p.slug,User:'1000:1000',WorkingDir:'/var/www/html',Env:['HOME=/var/www/html',`PS1=project@${p.slug}:/var/www/html$ `],Labels:{'zawertun.project':p.id,'zawertun.owner':p.user_id,'zawertun.approved-image-ref':reference},HostConfig:{NetworkMode:name,Binds:[`/opt/zawertun-host/data/projects/${p.id}:/var/www/html:rw`],ReadonlyRootfs:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],Memory:p.memory_mb*1024*1024,MemorySwap:p.memory_mb*1024*1024,NanoCpus:nanoCpus,PidsLimit:pidsLimit,Tmpfs:{'/tmp':'rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000'},LogConfig:logConfig,RestartPolicy:{Name:'unless-stopped'}}});
  const info=await created.inspect();
  if(!identifier.test(created.id)||info.Id!==created.id||info.Name!=='/'+containerName
    ||info.Config?.Labels?.['zawertun.project']!==p.id||info.Config?.Labels?.['zawertun.owner']!==p.user_id){
   throw failure(503,'PROJECT_RUNTIME_POLICY_DRIFT');
  }
  ownedCreated=true;
  const initialNetwork=info.NetworkSettings?.Networks?.[name]?.NetworkID;
  // Docker may not populate NetworkID until a newly created container starts.
  // Accept that absence only in its exact never-started state. NetworkMode was
  // independently approved before creation and the broker validates the fixed
  // recipe. A nonempty ID, and every post-start ID, must match the pinned one.
  // A stopped restore saves that independent pin, but strict Rust adoption may
  // still refuse this container until an operator-controlled resume establishes
  // its actual network attachment; this exception is not writer readiness.
  if(info.Image!==approved.Id||info.State?.Running!==false||info.State?.Status!=='created'
    ||(initialNetwork!==undefined&&initialNetwork!==''&&initialNetwork!==network.Id)
    ||info.Config?.Labels?.['zawertun.approved-image-ref']!==reference){throw failure(503,'PROJECT_RUNTIME_POLICY_DRIFT');}
  if(start){
   await created.start();await settle();
   const running=await created.inspect();
   if(!running.State?.Running||running.Id!==created.id||running.Image!==approved.Id||running.Name!=='/'+containerName
     ||running.Config?.Labels?.['zawertun.project']!==p.id||running.Config?.Labels?.['zawertun.owner']!==p.user_id
     ||running.Config?.Labels?.['zawertun.approved-image-ref']!==reference
     ||running.NetworkSettings?.Networks?.[name]?.NetworkID!==network.Id){throw failure(503,'PROJECT_RUNTIME_UNCONFIRMED');}
  }
  completing=true;
  await configurations.complete(p.id,operation.generation,created.id);
  return created.id;
 }catch(error){
  const rejectedCompletion=knownConfigurationCodes.has((error as {code?:string})?.code??'');
  // An unknown completion may already have committed. Neither this workflow nor
  // its caller may remove that container/project by name after the lost ACK.
  if(created&&ownedCreated&&(!completing||rejectedCompletion))await created.remove({force:true}).catch(()=>{});
  await configurations.uncertain(p.id,operation.generation).catch(()=>{});
  throw failure(503,'RUNTIME_CONFIGURATION_UNCERTAIN');
 }
}
