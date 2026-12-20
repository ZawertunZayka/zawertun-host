import {logConfig} from '../policy.mjs';
const id='123e4567-e89b-42d3-a456-426614174000';
export function projectSpec(){
 return {
  name:`zh-p-${id}`,Image:'zawertun/php:local',Hostname:'school-site',User:'1000:1000',WorkingDir:'/var/www/html',
  Env:['HOME=/var/www/html','PS1=project@school-site:/var/www/html$ '],
  Labels:{'zawertun.project':id,'zawertun.owner':id},
  HostConfig:{
   NetworkMode:`zh-net-${id}`,Binds:[`/opt/zawertun-host/data/projects/${id}:/var/www/html:rw`],
   ReadonlyRootfs:true,CapDrop:['ALL'],
   SecurityOpt:['no-new-privileges:true'],Memory:128*1024*1024,MemorySwap:128*1024*1024,
   NanoCpus:250000000,PidsLimit:64,Tmpfs:{'/tmp':'rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000'},
   LogConfig:logConfig,RestartPolicy:{Name:'unless-stopped'},
  },
 };
}

export function net2ftpSpecs(){
 const secret=`/opt/zawertun-host/data/net2ftp-secrets/${id}/sftp-password:/run/secrets/sftp-password:ro`;
 const security={ReadonlyRootfs:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],
  LogConfig:logConfig,RestartPolicy:{Name:'no'}};
 return [
  {
   name:`zh-n2f-sftp-${id}`,Image:'zawertun/net2ftp-sftp:local',Hostname:'zh-sftp',Env:[],
   Labels:{'zawertun.project':id,'zawertun.net2ftp':'sftp'},ExposedPorts:{'2222/tcp':{}},
   NetworkingConfig:{EndpointsConfig:{[`zh-n2f-${id}`]:{Aliases:['zh-sftp']}}},
   HostConfig:{...security,NetworkMode:`zh-n2f-${id}`,
    Binds:[`/opt/zawertun-host/data/projects/${id}:/srv/files:rw`,`zh-n2f-keys-${id}:/keys`,secret],
    CapAdd:['CHOWN','DAC_OVERRIDE','SETUID','SETGID','SYS_CHROOT'],
    Memory:32*1024*1024,MemorySwap:32*1024*1024,NanoCpus:100000000,PidsLimit:24,
    Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m','/run/sshd':'rw,nosuid,nodev,noexec,size=1m','/run/auth':'rw,nosuid,nodev,noexec,size=1m,mode=700'},
   },
  },
  {
   name:`zh-n2f-${id}`,Image:'zawertun/net2ftp:local',Hostname:'net2ftp',Env:[`PROJECT_PATH=/_net2ftp/${id}`],
   Labels:{'zawertun.project':id,'zawertun.net2ftp':'app'},ExposedPorts:{'8080/tcp':{}},
   NetworkingConfig:{EndpointsConfig:{[`zh-n2f-${id}`]:{Aliases:['net2ftp']}}},
   HostConfig:{...security,NetworkMode:`zh-n2f-${id}`,Binds:[secret],
    Memory:128*1024*1024,MemorySwap:128*1024*1024,NanoCpus:250000000,PidsLimit:48,
    Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82','/var/www/html/temp':'rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82','/var/www/html/logs':'rw,nosuid,nodev,noexec,size=4m,uid=82,gid=82'},
   },
  },
  {
   name:`zh-n2f-gateway-${id}`,Image:'zawertun/net2ftp-gateway:local',Hostname:`zh-n2f-gateway-${id}`,
   Env:[`PROJECT_ID=${id}`],Labels:{'zawertun.project':id,'zawertun.net2ftp':'gateway'},ExposedPorts:{'8080/tcp':{}},
   HostConfig:{...security,NetworkMode:`zh-n2f-in-${id}`,
    Memory:16*1024*1024,MemorySwap:16*1024*1024,NanoCpus:100000000,PidsLimit:24,
    Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m,uid=101,gid=101'},
   },
  },
 ];
}
