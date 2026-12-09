// Request-local coalescing only: never retain account usage across HTTP requests.
// Projects must already have been selected/authorized by the route from SQL.
export function projectDiskReader(input:{actorId:string;role:string;mode:'project'|'account';request:(body:object)=>Promise<any>}){
 let ownUsage:Promise<any>|undefined;
 return (project:{id:string;user_id:string}):Promise<any>=>{
  if(input.mode==='account'){
   if(project.user_id===input.actorId){
    ownUsage??=input.request({op:'account-usage',account:input.actorId}).catch(()=>null);
    return ownUsage;
   }
   // A project membership never grants access to the owner's account aggregate.
   if(input.role!=='admin')return Promise.resolve(null);
  }
  // Admin/legacy reads retain the transport's authoritative project-owner lookup.
  return input.request({op:'usage',id:project.id}).catch(()=>null);
 };
}
