export function allocateProjectStorage(input:{quotaMb:number,projectCapMb:number,maxProjects:number,projectCount:number,allocatedMb:number}):number{
 const {quotaMb,projectCapMb,maxProjects,projectCount,allocatedMb}=input;
 if(projectCount>=maxProjects||allocatedMb>=quotaMb)return 0;
 const remaining=quotaMb-allocatedMb;
 const slots=Math.max(1,maxProjects-projectCount);
 return Math.max(0,Math.min(projectCapMb,Math.floor(remaining/slots)));
}
