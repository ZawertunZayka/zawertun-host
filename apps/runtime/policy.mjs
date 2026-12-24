import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const projectId=new RegExp(`^${uuid}$`);
const containerName=new RegExp(`^zh-(p|sftp|n2f|n2f-sftp|n2f-gateway)-(${uuid})$`);
const networkName=new RegExp(`^zh-(net|n2f|n2f-in)-(${uuid})$`);
const volumeName=new RegExp(`^zh-(sshkeys|n2f-keys)-(${uuid})$`);
const packages=new Set(['curl','git','imagemagick','ffmpeg','zip','unzip']);
const mib=1024*1024;
export const logConfig={Type:'json-file',Config:{'max-size':'5m','max-file':'2'}};

/** Conservative preflight budget. Docker build cache has no hard storage quota. */
export function packageImageBudget(images){
 const unavailable=()=>Object.assign(new Error('Package image inventory unavailable'),{statusCode:409});
 if(!Array.isArray(images))throw unavailable();
 const owned=new Map();
 for(const image of images){
  const tagged=Array.isArray(image.RepoTags)&&image.RepoTags.some(tag=>/^zawertun\/(php|static):pkg-[0-9a-f]{16}$/.test(tag));
  if(!tagged&&image.Labels?.['zawertun.package-image']!=='true')continue;
  if(typeof image.Id!=='string'||!image.Id||!Number.isSafeInteger(image.Size)||image.Size<0)throw unavailable();
  owned.set(image.Id,Math.max(owned.get(image.Id)??0,image.Size));
 }
 const bytes=[...owned.values()].reduce((sum,size)=>sum+size,0);
 if(owned.size>=32||bytes>=6*1024**3){
  throw Object.assign(new Error('Package image cache budget reached'),{statusCode:409});
 }
 return {count:owned.size,bytes};
}

export function denied(message='Runtime operation is not permitted'){
 return Object.assign(new Error(message),{statusCode:403});
}

export function requirePolicy(condition){
 if(!condition)throw denied();
}

export function exact(actual,expected){
 try{assert.deepStrictEqual(actual,expected);}
 catch{throw denied('Runtime request does not match the permitted template');}
 return expected;
}

function nameParts(pattern,name){
 const match=pattern.exec(name);
 requirePolicy(match);
 return {kind:match[1],id:match[2]};
}

export function containerIdentity(info){
 const name=String(info.Name??'').replace(/^\//,'');
 const identity=nameParts(containerName,name);
 requirePolicy(info.Config?.Labels?.['zawertun.project']===identity.id);
 const role={n2f:'app','n2f-sftp':'sftp','n2f-gateway':'gateway'}[identity.kind];
 if(role)requirePolicy(info.Config.Labels['zawertun.net2ftp']===role);
 return {...identity,name};
}

export function networkIdentity(info){
 const identity=nameParts(networkName,info.Name);
 requirePolicy(info.Internal===true&&info.Labels?.['zawertun.project']===identity.id);
 const purpose={n2f:'private','n2f-in':'ingress'}[identity.kind];
 if(purpose)requirePolicy(info.Labels['zawertun.net2ftp']===purpose);
 return identity;
}

export function volumeIdentity(info){
 const identity=nameParts(volumeName,info.Name);
 // Original native SFTP volumes predate ownership labels. Their exact UUID name
 // remains supported, and their mountpoints never cross the broker boundary.
 if(identity.kind==='n2f-keys')requirePolicy(info.Labels?.['zawertun.project']===identity.id);
 return identity;
}

export function networkSpec(body){
 const {kind,id}=nameParts(networkName,body.Name);
 const purpose={n2f:'private','n2f-in':'ingress'}[kind];
 const short=id.replaceAll('-','').slice(0,10);
 const bridge=kind==='net'?`zh${short}`:`zhn${kind==='n2f'?'p':'i'}${short}`;
 const labels={'zawertun.project':id,...(purpose?{'zawertun.net2ftp':purpose}:{})};
 return exact(body,{
  Name:body.Name,Internal:true,CheckDuplicate:true,
  Options:{'com.docker.network.bridge.name':bridge},Labels:labels,
 });
}

export function volumeSpec(body){
 const {kind,id}=nameParts(volumeName,body.Name);
 return exact(body,kind==='sshkeys'?{Name:body.Name}:{
  Name:body.Name,Labels:{'zawertun.project':id,'zawertun.net2ftp':'keys'},
 });
}

function hostConfig(memory,cpu,pids,rootfs=true){
 return {
  ReadonlyRootfs:rootfs,CapDrop:['ALL'],
  SecurityOpt:['no-new-privileges:true'],
  Memory:memory,MemorySwap:memory,NanoCpus:cpu,PidsLimit:pids,
  LogConfig:logConfig,RestartPolicy:{Name:'no'},
 };
}

export function projectImageReference(value){
 return typeof value==='string'&&/^zawertun\/(php|static):(local|pkg-[0-9a-f]{16})$/.test(value);
}

export function containerSpec(body,name,limits){
 const {kind,id}=nameParts(containerName,name);
 const labels={'zawertun.project':id};
 const projectBind=`/opt/zawertun-host/data/projects/${id}`;
 const secretBind=`/opt/zawertun-host/data/net2ftp-secrets/${id}/sftp-password:/run/secrets/sftp-password:ro`;
 const sftpCaps=['CHOWN','DAC_OVERRIDE','SETUID','SETGID','SYS_CHROOT'];
 let expected;
 if(kind==='p'){
  requirePolicy(projectImageReference(body.Image));
  const approved=body.Labels?.['zawertun.approved-image-ref'];
  if(approved!==undefined)requirePolicy(approved===body.Image&&projectImageReference(approved));
  requirePolicy(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(body.Hostname));
  requirePolicy(projectId.test(body.Labels?.['zawertun.owner']));
  const memory=body.HostConfig?.Memory;
  requirePolicy(Number.isInteger(memory)&&memory>=32*mib&&memory<=limits.memoryMb*mib);
  expected={
   Image:body.Image,Hostname:body.Hostname,User:'1000:1000',WorkingDir:'/var/www/html',
   Env:['HOME=/var/www/html',`PS1=project@${body.Hostname}:/var/www/html$ `],
   Labels:{...labels,'zawertun.owner':body.Labels['zawertun.owner'],...(approved===undefined?{}:{'zawertun.approved-image-ref':approved})},
   HostConfig:{
    ...hostConfig(memory,Math.floor(limits.cpu*1e9),limits.pids),
    NetworkMode:`zh-net-${id}`,Binds:[`${projectBind}:/var/www/html:rw`],
    Tmpfs:{'/tmp':'rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000'},
    RestartPolicy:{Name:'unless-stopped'},
   },
  };
 }else if(kind==='sftp'){
  const key=body.Env?.[0];
  requirePolicy(typeof key==='string'&&key.length<=2011&&/^PUBLIC_KEY=(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256) [A-Za-z0-9+/]+=*(?: [^\r\n]*)?$/.test(key));
  const port=body.HostConfig?.PortBindings?.['2222/tcp']?.[0]?.HostPort;
  requirePolicy(port===''||(/^\d{1,5}$/.test(port)&&Number(port)>=1024&&Number(port)<=65535));
  expected={
   Image:'zawertun/sftp:local',Env:[key],Labels:labels,ExposedPorts:{'2222/tcp':{}},
   HostConfig:{
    ...hostConfig(32*mib,100000000,24),
    NetworkMode:limits.sftpNetwork,Binds:[`${projectBind}:/srv/files:rw`,`zh-sshkeys-${id}:/keys`],
    CapAdd:sftpCaps,Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m'},
    PortBindings:{'2222/tcp':[{HostIp:'127.0.0.1',HostPort:port}]},
    RestartPolicy:{Name:'unless-stopped'},
   },
  };
 }else if(kind==='n2f-sftp'){
  expected={
   Image:'zawertun/net2ftp-sftp:local',Hostname:'zh-sftp',Env:[],
   Labels:{...labels,'zawertun.net2ftp':'sftp'},ExposedPorts:{'2222/tcp':{}},
   NetworkingConfig:{EndpointsConfig:{[`zh-n2f-${id}`]:{Aliases:['zh-sftp']}}},
   HostConfig:{
    ...hostConfig(32*mib,100000000,24),NetworkMode:`zh-n2f-${id}`,
    Binds:[`${projectBind}:/srv/files:rw`,`zh-n2f-keys-${id}:/keys`,secretBind],CapAdd:sftpCaps,
    Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m','/run/sshd':'rw,nosuid,nodev,noexec,size=1m','/run/auth':'rw,nosuid,nodev,noexec,size=1m,mode=700'},
   },
  };
 }else if(kind==='n2f'){
  expected={
   Image:'zawertun/net2ftp:local',Hostname:'net2ftp',Env:[`PROJECT_PATH=/_net2ftp/${id}`],
   Labels:{...labels,'zawertun.net2ftp':'app'},ExposedPorts:{'8080/tcp':{}},
   NetworkingConfig:{EndpointsConfig:{[`zh-n2f-${id}`]:{Aliases:['net2ftp']}}},
   HostConfig:{
    ...hostConfig(128*mib,250000000,48),NetworkMode:`zh-n2f-${id}`,Binds:[secretBind],
    Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82',
     '/var/www/html/temp':'rw,nosuid,nodev,noexec,size=32m,uid=82,gid=82',
     '/var/www/html/logs':'rw,nosuid,nodev,noexec,size=4m,uid=82,gid=82'},
   },
  };
 }else{
  expected={
   Image:'zawertun/net2ftp-gateway:local',Hostname:name,Env:[`PROJECT_ID=${id}`],
   Labels:{...labels,'zawertun.net2ftp':'gateway'},ExposedPorts:{'8080/tcp':{}},
   HostConfig:{
    ...hostConfig(16*mib,100000000,24),NetworkMode:`zh-n2f-in-${id}`,
    Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m,uid=101,gid=101'},
   },
  };
 }
 // Dockerode serializes the name into both the query and JSON body.
 return exact(body,{name,...expected});
}

export function networkAttachment(network,container,body,disconnect=false){
 const net=networkIdentity(network);
 const special=String(container.Name).replace(/^\//,'');
 let aliases=[];
 if(special==='zh-caddy')requirePolicy(['net','n2f-in'].includes(net.kind));
 else if(special==='zh-mariadb'){
  requirePolicy(net.kind==='net');
  aliases=['database'];
 }else{
  const target=containerIdentity(container);
  requirePolicy(target.id===net.id);
  requirePolicy((net.kind==='net'&&target.kind==='p')||
   (net.kind==='n2f'&&['n2f','n2f-sftp','n2f-gateway'].includes(target.kind))||
   (net.kind==='n2f-in'&&target.kind==='n2f-gateway'));
  aliases={n2f:['net2ftp'],'n2f-sftp':['zh-sftp'],'n2f-gateway':['zh-n2f-gateway']}[target.kind]??[];
 }
 if(disconnect)return exact(body,{Container:body.Container,Force:true});
 const expected={Container:body.Container};
 if(body.EndpointConfig!==undefined)expected.EndpointConfig={Aliases:aliases};
 return exact(body,expected);
}

export function execSpec(container,body){
 const name=String(container.Name).replace(/^\//,'');
 if(name==='zh-caddy')return exact(body,{
  Cmd:['caddy','validate','--config','/etc/caddy/Caddyfile.next','--adapter','caddyfile'],
  AttachStdout:true,AttachStderr:true,
 });
 const target=containerIdentity(container);
 requirePolicy(target.kind==='p');
 if(body?.Tty===false){
  requirePolicy(container.Config?.Labels?.['zawertun.approved-image-ref']==='zawertun/php:local'
   &&container.Config.Labels['zawertun.wordpress']==='true'&&container.State?.Running===true);
  return exact(body,{
   Cmd:['php','/usr/local/lib/zsti-install-wordpress.php'],User:'1000:1000',WorkingDir:'/var/www/html',
   AttachStdin:true,AttachStdout:true,AttachStderr:true,Tty:false,
  });
 }
 const slug=container.Config?.Hostname;
 requirePolicy(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(slug));
 return exact(body,{
  Cmd:['/bin/sh','-i'],User:'1000:1000',WorkingDir:'/var/www/html',
  AttachStdin:true,AttachStdout:true,AttachStderr:true,Tty:true,
  Env:['HOME=/var/www/html',`PS1=project@${slug}:/var/www/html$ `],
 });
}

export function validatePackageBuild(archive,query){
 requirePolicy(archive.length>=1536&&archive.length<=16384&&archive.length%512===0);
 const text=(start,size)=>archive.subarray(start,start+size).toString().replace(/\0.*$/s,'');
 requirePolicy(text(0,100)==='Dockerfile'&&['0',''].includes(text(156,1))&&text(157,100)===''&&text(345,155)==='');
 const sizeText=text(124,12).trim();
 requirePolicy(/^[0-7]+$/.test(sizeText));
 const size=parseInt(sizeText,8);
 requirePolicy(size>0&&size<=1024);
 const dockerfile=archive.subarray(512,512+size).toString();
 requirePolicy(archive.subarray(512+size).every(byte=>byte===0));
 const match=/^FROM zawertun\/(php|static):local\nLABEL zawertun\.package-image="true"\nUSER root\nRUN apk add --no-cache ([a-z ]+)\nUSER 1000:1000\n$/.exec(dockerfile);
 requirePolicy(match);
 const selected=match[2].split(' ');
 requirePolicy(selected.length<=6&&selected.every(value=>packages.has(value))&&
  new Set(selected).size===selected.length&&selected.join(',')===[...selected].sort().join(','));
 const tag=`zawertun/${match[1]}:pkg-${createHash('sha256').update(selected.join(',')).digest('hex').slice(0,16)}`;
 exact(Object.fromEntries(query),{t:tag,rm:'true',forcerm:'true',memory:'536870912'});
 return tag;
}
