import {docker} from './dockerClient.js';
import {unlink,rmdir} from 'node:fs/promises';
import {createNet2FtpNetworks,createNet2FtpSecret} from './net2ftpCredentials.js';
import {logConfig} from './runtime.js';

const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const secretRoot='/run/zawertun-net2ftp-secrets';
const hostRoot='/opt/zawertun-host/data';
const names=(id:string)=>{
 if(!idPattern.test(id))throw new Error('Invalid project id');
 return {app:`zh-n2f-${id}`,sftp:`zh-n2f-sftp-${id}`,gateway:`zh-n2f-gateway-${id}`,keys:`zh-n2f-keys-${id}`,secret:`zh-n2f-secret-${id}`};
};
const containerIfPresent=async(name:string)=>docker.getContainer(name).inspect().catch((e:any)=>{if(e.statusCode===404)return null;throw e;});
const removeContainer=async(name:string,id:string,kind:string)=>{
 const c=docker.getContainer(name),info=await c.inspect().catch((e:any)=>{if(e.statusCode===404)return null;throw e;});
 if(!info)return;
 if(info.Config?.Labels?.['zawertun.project']!==id||info.Config?.Labels?.['zawertun.net2ftp']!==kind)throw new Error('Net2FTP resource ownership mismatch');
 await c.remove({force:true});
};
async function disconnectCaddyFromNetwork(networkName:string){
 const caddy=await docker.getContainer('zh-caddy').inspect().catch((e:any)=>{if(e.statusCode===404)return null;throw e;});
 if(caddy?.NetworkSettings?.Networks?.[networkName])await docker.getNetwork(networkName).disconnect({Container:'zh-caddy',Force:true});
}

export async function ensureNet2Ftp(project:any,limits:{maxRunning:number}):Promise<{path:string}>{
 const id=String(project.id);const n=names(id);
 if(project.runtime!=='php'||project.execution_mode!=='docker'||project.status!=='running')throw Object.assign(new Error('Net2FTP requires a running PHP container project'),{statusCode:409});
 const existing=await containerIfPresent(n.app);
 if(existing?.State?.Running){
  if(existing.Config?.Labels?.['zawertun.project']!==id||existing.Config?.Labels?.['zawertun.net2ftp']!=='app')throw new Error('Net2FTP resource ownership mismatch');
  if(!await net2ftpInstance(id))throw Object.assign(new Error('NET2FTP_NOT_RUNNING'),{statusCode:409});
  return {path:`/_net2ftp/${id}/`};
 }
 if(existing)await stopNet2Ftp(id);
 const active=await docker.listContainers({filters:JSON.stringify({label:['zawertun.net2ftp=app'],status:['running']})});
 if(active.length>=limits.maxRunning)throw Object.assign(new Error('Net2FTP capacity reached'),{statusCode:409});
 let secretCreated=false;
 try{
  await createNet2FtpSecret(id);secretCreated=true;
  const secretPath=`${hostRoot}/net2ftp-secrets/${id}/sftp-password`;
  const secretBind=`${secretPath}:/run/secrets/sftp-password:ro`;
  const networks=await createNet2FtpNetworks(id,docker as any);
  await docker.createVolume({Name:n.keys,Labels:{'zawertun.project':id,'zawertun.net2ftp':'keys'}});
  const sftp=await docker.createContainer({
   name:n.sftp,Image:'zawertun/net2ftp-sftp:local',Hostname:'zh-sftp',Env:[],Labels:{'zawertun.project':id,'zawertun.net2ftp':'sftp'},
   ExposedPorts:{'2222/tcp':{}},NetworkingConfig:{EndpointsConfig:{[networks.privateName]:{Aliases:['zh-sftp']}}},HostConfig:{NetworkMode:networks.privateName,Binds:[`${hostRoot}/projects/${id}:/srv/files:rw`,`${n.keys}:/keys`,secretBind],ReadonlyRootfs:true,CapDrop:['ALL'],CapAdd:['CHOWN','DAC_OVERRIDE','SETUID','SETGID','SYS_CHROOT'],SecurityOpt:['no-new-privileges:true'],Memory:32*1024*1024,MemorySwap:32*1024*1024,NanoCpus:100000000,PidsLimit:24,Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m','/run/sshd':'rw,nosuid,nodev,noexec,size=1m','/run/auth':'rw,nosuid,nodev,noexec,size=1m,mode=700'},LogConfig:logConfig,RestartPolicy:{Name:'no'}}
  });
  await sftp.start();
  const app=await docker.createContainer({
   name:n.app,Image:'zawertun/net2ftp:local',Hostname:'net2ftp',Env:[`PROJECT_PATH=/_net2ftp/${id}`],Labels:{'zawertun.project':id,'zawertun.net2ftp':'app'},
   ExposedPorts:{'8080/tcp':{}},NetworkingConfig:{EndpointsConfig:{[networks.privateName]:{Aliases:['net2ftp']}}},HostConfig:{NetworkMode:networks.privateName,Binds:[secretBind],ReadonlyRootfs:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],Memory:128*1024*1024,MemorySwap:128*1024*1024,NanoCpus:250000000,PidsLimit:48,Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82','/var/www/html/temp':'rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82','/var/www/html/logs':'rw,nosuid,nodev,noexec,size=4m,uid=82,gid=82'},LogConfig:logConfig,RestartPolicy:{Name:'no'}}
  });
  await app.start();
  const gateway=await docker.createContainer({
   name:n.gateway,Image:'zawertun/net2ftp-gateway:local',Hostname:n.gateway,Env:[`PROJECT_ID=${id}`],Labels:{'zawertun.project':id,'zawertun.net2ftp':'gateway'},
   ExposedPorts:{'8080/tcp':{}},HostConfig:{NetworkMode:networks.ingressName,ReadonlyRootfs:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],Memory:16*1024*1024,MemorySwap:16*1024*1024,NanoCpus:100000000,PidsLimit:24,Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m,uid=101,gid=101'},LogConfig:logConfig,RestartPolicy:{Name:'no'}}
  });
  await gateway.start();
  await docker.getNetwork(networks.privateName).connect({Container:gateway.id,EndpointConfig:{Aliases:['zh-n2f-gateway']}});
  const appState=await app.inspect(),gatewayState=await gateway.inspect(),sftpState=await sftp.inspect();
  if(!appState.State.Running||!gatewayState.State.Running||!sftpState.State.Running)throw new Error('Net2FTP runtime failed to start');
  return {path:`/_net2ftp/${id}/`};
 }catch(error){
  await Promise.allSettled([removeContainer(n.gateway,id,'gateway'),removeContainer(n.app,id,'app'),removeContainer(n.sftp,id,'sftp')]);
  await stopNet2Ftp(id).catch(()=>{});
  if(secretCreated)await removeSecret(id);
  throw error;
 }
}

async function removeSecret(id:string){
 const file=`${secretRoot}/${id}/sftp-password`;
 await unlink(file).catch(()=>{});await rmdir(`${secretRoot}/${id}`).catch(()=>{});
}

export async function stopNet2Ftp(projectId:string):Promise<boolean>{
 const id=projectId,n=names(id);
 const [app,gateway]=await Promise.all([containerIfPresent(n.app),containerIfPresent(n.gateway)]);
 const proxyChanged=app?.State?.Running===true&&gateway?.State?.Running===true&&
  app.Config?.Labels?.['zawertun.project']===id&&app.Config?.Labels?.['zawertun.net2ftp']==='app'&&
  gateway.Config?.Labels?.['zawertun.project']===id&&gateway.Config?.Labels?.['zawertun.net2ftp']==='gateway';
 await disconnectCaddyFromNetwork(`zh-n2f-in-${id}`);
 await removeContainer(n.gateway,id,'gateway');await removeContainer(n.app,id,'app');await removeContainer(n.sftp,id,'sftp');
 for(const networkName of [`zh-n2f-${id}`,`zh-n2f-in-${id}`]){
  const network=docker.getNetwork(networkName),info=await network.inspect().catch((e:any)=>{if(e.statusCode===404)return null;throw e;});
  if(info){if(info.Labels?.['zawertun.project']!==id)throw new Error('Net2FTP network ownership mismatch');await network.remove();}
 }
 for(const name of [n.keys]){
  const volume=docker.getVolume(name),info=await volume.inspect().catch((e:any)=>{if(e.statusCode===404)return null;throw e;});
  if(info&&info.Labels?.['zawertun.project']===id)await volume.remove();
 }
 await removeSecret(id);
 return proxyChanged;
}

export function net2FtpAvailable(project:any):boolean{return project?.runtime==='php'&&project?.execution_mode==='docker'&&project?.status==='running';}

/** Only a live, labelled trio for the requested project can receive a browser session. */
export async function net2ftpInstance(id:string):Promise<string|null>{
 const n=names(id);
 const roles=['app','gateway','sftp'] as const;
 const states=await Promise.all(roles.map(role=>containerIfPresent(n[role])));
 if(!states.every((info,index)=>info?.State.Running&&info.Id&&info.State.StartedAt&&info.Config.Labels?.['zawertun.project']===id&&
  info.Config.Labels?.['zawertun.net2ftp']===roles[index]))return null;
 return states.map(info=>info!.Id+':'+info!.State.StartedAt).join('/');
}
