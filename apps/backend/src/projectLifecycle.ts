export type ProjectMode={execution_mode?:string;status:string};
export type ProjectAction='start'|'stop'|'restart';

export function hasProjectContainer(project:ProjectMode):boolean{return (project.execution_mode??'docker')==='docker';}
export function isSharedPhpProject(project:{runtime:string;execution_mode?:string}):boolean{return project.runtime==='php'&&project.execution_mode==='shared_php';}

export async function withProjectContainer<T>(project:ProjectMode,operation:()=>Promise<T>):Promise<T|undefined>{
 if(!hasProjectContainer(project))return undefined;
 return operation();
}

export async function projectStatus(project:ProjectMode,inspect:()=>Promise<string|null>):Promise<string>{
 if(!hasProjectContainer(project)||!['running','stopped'].includes(project.status))return project.status;
 return await inspect()??project.status;
}

export async function applyStaticProjectAction(project:ProjectMode,action:ProjectAction,deps:{updateStatus:(status:string)=>Promise<void>;reloadProxy:()=>Promise<void>}):Promise<boolean>{
 if(hasProjectContainer(project))return false;
 if(!['running','stopped'].includes(project.status))throw Object.assign(new Error('PROJECT_PROVISIONING_STATE_CHANGED'),{statusCode:409,code:'PROJECT_PROVISIONING_STATE_CHANGED'});
 if(action==='restart'){await deps.reloadProxy();return true;}
 const previous=project.status,next=action==='stop'?'stopped':'running';
 if(previous===next){await deps.reloadProxy();return true;}
 await deps.updateStatus(next);
 try{await deps.reloadProxy();project.status=next;return true;}
 catch(error){
  await deps.updateStatus(previous).catch(()=>{});
  await deps.reloadProxy().catch(()=>{});
  throw error;
 }
}

export function requireProjectContainer(project:ProjectMode):void{
 if(!hasProjectContainer(project))throw Object.assign(new Error('This action requires a Docker project'),{statusCode:409});
}
