export const companionRoles=['app','gateway','sftp'] as const;
type Role=typeof companionRoles[number];
type Companion={
 Id:string;
 State:{Running:boolean;StartedAt:string;Health?:{Status:string}};
 Config:{Labels:Record<string,string>};
};

// A missing component is recoverable on an explicit owner start. Ambiguous
// metadata must stop the operation before disconnecting or removing anything.
export function net2ftpState(project:string,parts:Record<Role,Companion|null>){
 const identities=new Set<string>();
 const generation:string[]=[];
 for(const role of companionRoles){
  const info=parts[role];
  if(!info)continue;
  if(!/^[a-f0-9]{64}$/.test(info.Id)||identities.has(info.Id)||
     info.Config?.Labels?.['zawertun.project']!==project||info.Config.Labels['zawertun.net2ftp']!==role||
     typeof info.State?.Running!=='boolean'||(info.State.Running&&!info.State.StartedAt)){
   throw new Error('Net2FTP resource ownership or state mismatch');
  }
  identities.add(info.Id);
  if(info.State.Running)generation.push(info.Id+':'+info.State.StartedAt);
 }
 return {
  parts,
  partial:identities.size>0&&generation.length<companionRoles.length,
  instance:generation.length===companionRoles.length&&parts.gateway?.State.Health?.Status==='healthy'?generation.join('/'):null,
 };
}
