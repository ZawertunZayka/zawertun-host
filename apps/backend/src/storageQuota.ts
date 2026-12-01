export const minimumProjectStorageMb=64;

export function allocateProjectStorage(input:{quotaMb:number,projectCapMb:number,maxProjects:number,projectCount:number,allocatedMb:number}):number{
 const {quotaMb,projectCapMb,maxProjects,projectCount,allocatedMb}=input;
 const remaining=quotaMb-allocatedMb;
 if(projectCount>=maxProjects||remaining<minimumProjectStorageMb)return 0;
 const slots=Math.min(maxProjects-projectCount,Math.floor(remaining/minimumProjectStorageMb));
 return Math.min(projectCapMb,Math.floor(remaining/slots));
}
