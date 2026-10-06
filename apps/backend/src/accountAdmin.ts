type ProjectRef={id:string;execution_mode?:string};
type AccountAdminDependencies={
 exclusive:<T>(fn:()=>Promise<T>)=>Promise<T>;
 store:{setBan:(userId:string,until:Date|null,reason?:string)=>Promise<void>;clearBan:(userId:string)=>Promise<void>;deleteSessions:(userId:string)=>Promise<void>;listProjects:(userId:string)=>Promise<ProjectRef[]>};
 containers:{stopProject:(projectId:string)=>Promise<void>;stopSftp:(projectId:string)=>Promise<void>;stopNet2Ftp?:(projectId:string)=>Promise<void>;stopStaticProject?:(projectId:string)=>Promise<void>};
};

export function createAccountAdmin(deps:AccountAdminDependencies){
 return {
  async applyBan(userId:string,until:Date|null,reason?:string):Promise<{stoppedProjects:number;failures:string[]}>{
   return deps.exclusive(async()=>{
    await deps.store.setBan(userId,until,reason);
    await deps.store.deleteSessions(userId);
    const owned=await deps.store.listProjects(userId);const failures:string[]=[];let stoppedProjects=0;
    for(const project of owned){
     const results=project.execution_mode==='static'
      ?await Promise.allSettled([deps.containers.stopStaticProject?.(project.id)??Promise.resolve()])
      :await Promise.allSettled([deps.containers.stopProject(project.id),deps.containers.stopSftp(project.id),deps.containers.stopNet2Ftp?.(project.id)??Promise.resolve()]);
     if(results.every(result=>result.status==='fulfilled'))stoppedProjects++;else failures.push(project.id);
    }
    return {stoppedProjects,failures};
   });
  },
  async liftBan(userId:string){return deps.exclusive(()=>deps.store.clearBan(userId));}
 };
}
