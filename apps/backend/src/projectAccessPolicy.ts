import {effectiveProjectPermissions,hasProjectPermission,normalizeProjectPermissions,type ProjectPermission,type ProjectPermissions} from './projectPermissions.js';

export type AccessProject={id:string;user_id:string};
export type ProjectAccess={isOwner:boolean;permissions:ProjectPermissions};
export type VisibleProject<T extends AccessProject>=ProjectAccess&{project:T};

export function resolveProjectAccess(input:{project:AccessProject|null;actorId:string;actorRole:string;membershipPermissions:unknown|null},required?:ProjectPermission):ProjectAccess|null{
 const {project,actorId,actorRole,membershipPermissions}=input;
 if(!project)return null;
 const isOwner=project.user_id===actorId,isAdmin=actorRole==='admin';
 if(!isOwner&&!isAdmin&&membershipPermissions===null)return null;
 let permissions:ProjectPermissions;
 try{permissions=effectiveProjectPermissions(membershipPermissions,{owner:isOwner,admin:isAdmin});}catch{return null;}
 if(required&&!hasProjectPermission(permissions,required))return null;
 return {isOwner,permissions};
}

export function visibleProjectAccess<T extends AccessProject>(ownedProjects:T[],sharedProjects:Array<{project:T;permissions:unknown}>,actorId:string,actorRole:string):VisibleProject<T>[]{
 const visible=new Map<string,VisibleProject<T>>();
 for(const project of ownedProjects){const access=resolveProjectAccess({project,actorId,actorRole,membershipPermissions:null});if(access)visible.set(project.id,{project,...access});}
 for(const row of sharedProjects){
  if(visible.has(row.project.id))continue;
  const access=resolveProjectAccess({project:row.project,actorId,actorRole,membershipPermissions:row.permissions});
  if(access)visible.set(row.project.id,{project:row.project,...access});
 }
 return [...visible.values()];
}
