import {docker} from './dockerClient.js';
export {docker} from './dockerClient.js';
import {config} from './config.js';
import {sql,db} from './db.js';
import {projects} from './schema.js';
import {eq} from 'drizzle-orm';
import {writeFile,rename} from 'node:fs/promises';
import tar from 'tar-stream';
import {createHash} from 'node:crypto';
import {projectProxySite} from './projectProxy.js';
import {hasProjectContainer} from './projectLifecycle.js';
import {net2FtpProxySite} from './net2ftpProxy.js';
export const cname=(id:string)=>'zh-p-'+id;
export const nname=(id:string)=>'zh-net-'+id;
export const logConfig={Type:'json-file',Config:{'max-size':'5m','max-file':'2'}};
let queue:Promise<any>=Promise.resolve();
let pendingOperations=0;
export function exclusive<T>(fn:()=>Promise<T>):Promise<T>{
 if(pendingOperations>=32)return Promise.reject(Object.assign(new Error('Platform operation queue is full'),{statusCode:503}));
 pendingOperations++;
 const next=queue.then(fn,fn).finally(()=>{pendingOperations--;});
 queue=next.catch(()=>{});
 return next;
}
export async function inspect(id:string){try {return await docker.getContainer(cname(id)).inspect();} catch(e:any){if(e.statusCode===404)return null;throw e;}}
let proxyQueue:Promise<void>=Promise.resolve();
export function reloadProxy(){
 const next=proxyQueue.then(applyProxyConfig);
 proxyQueue=next.catch(()=>{});
 return next;
}
async function applyProxyConfig(){
 const rows=(await sql`select id,slug,runtime,execution_mode,status from projects where status in ('running','stopped')`) as unknown as {id:string;slug:string;runtime:string;execution_mode:string;status:string}[];
 for(const p of rows.filter(hasProjectContainer))for(const name of ['zh-caddy','zh-mariadb']){try{await docker.getNetwork(nname(p.id)).connect({Container:name,EndpointConfig:{Aliases:name==='zh-mariadb'?['database']:[]}});}catch(e:any){if(!String(e.message).includes('already exists'))throw e;}}
 const activeNet2Ftp=await docker.listContainers({filters:JSON.stringify({label:['zawertun.net2ftp=app'],status:['running']})});
 const activeIds=new Set(activeNet2Ftp.map(c=>c.Labels?.['zawertun.project']).filter((id):id is string=>typeof id==='string'&&/^[0-9a-f-]{36}$/i.test(id)));
 const ingressNetworks=await docker.listNetworks({filters:JSON.stringify({label:['zawertun.net2ftp=ingress']})});
 const caddyInspect=await docker.getContainer('zh-caddy').inspect();
 for(const networkInfo of ingressNetworks){
  const id=networkInfo.Labels?.['zawertun.project'];
  if(!id||!networkInfo.Name.startsWith(`zh-n2f-in-${id}`))continue;
  const gateway=await docker.getContainer(`zh-n2f-gateway-${id}`).inspect().catch(()=>null);
  const project=rows.find(p=>p.id===id&&p.status==='running');
  if(activeIds.has(id)&&project&&gateway?.State?.Running){
   try{await docker.getNetwork(networkInfo.Name).connect({Container:'zh-caddy'});}catch(e:any){if(!String(e.message).includes('already exists'))throw e;}
  }else if(caddyInspect.NetworkSettings?.Networks?.[networkInfo.Name]){
   await docker.getNetwork(networkInfo.Name).disconnect({Container:'zh-caddy',Force:true}).catch(()=>{});
  }
 }
 const site=(host:string,body:string)=>`${host} {\n${body}\n}\n`;
 const net2ftpSites=rows.filter(p=>p.status==='running'&&activeIds.has(p.id)).map(p=>net2FtpProxySite(p.id)??'').join('');
 const strictCsp=`Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self' wss:; img-src 'self' data:; form-action 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'"`;
 const panel=` handle /api/* {\n  header {\n   X-Frame-Options DENY\n   ${strictCsp}\n  }\n  reverse_proxy backend:3000\n }\n${net2ftpSites} handle {\n  header {\n   X-Frame-Options DENY\n   ${strictCsp}\n  }\n  @hashedAssets path /assets/*\n  header @hashedAssets Cache-Control "public, max-age=31536000, immutable"\n  @appShell not path /assets/*\n  header @appShell Cache-Control "no-cache"\n  root * /srv/frontend\n  try_files {path} /index.html\n  file_server\n }`;
 const headers=` header {\n  Permissions-Policy "camera=(), microphone=(), geolocation=()"\n  X-Content-Type-Options nosniff\n  Referrer-Policy same-origin\n  Strict-Transport-Security "max-age=31536000"\n }`;
 const text=`{\n admin off\n auto_https disable_redirects\n}\n`+
 site(`http://${config.PANEL_HOST}`,` redir https://${config.PANEL_HOST}{uri} permanent`)+
 site(`https://localhost:8443, https://${config.PANEL_HOST}:8443`,` tls internal\n${headers}\n${panel}`)+
 site('http://panel-internal',` @insecure header X-Forwarded-Proto http\n redir @insecure https://${config.PANEL_HOST}{uri} permanent\n${headers}\n${panel}`)+
 site(`http://db.${config.BASE_DOMAIN}`,' reverse_proxy phpmyadmin:80')+
 site(`http://pgadmin.${config.BASE_DOMAIN}`,' reverse_proxy adminer:8080')+
 site(`http://${config.BASE_DOMAIN}`,` redir https://help.${config.BASE_DOMAIN}{uri} permanent`)+
 rows.map(p=>projectProxySite(p,config.BASE_DOMAIN)??'').join('')+
 site(':80',' respond "Unknown project" 404');
 await writeFile('/caddy/Caddyfile.next',text);
 const check=await docker.getContainer('zh-caddy').exec({Cmd:['caddy','validate','--config','/etc/caddy/Caddyfile.next','--adapter','caddyfile'],AttachStdout:true,AttachStderr:true});
 const stream=await check.start({});await new Promise<void>((resolve,reject)=>{stream.on('data',()=>{});stream.on('end',resolve);stream.on('error',reject);});
 if((await check.inspect()).ExitCode!==0)throw new Error('Invalid proxy configuration');
 await rename('/caddy/Caddyfile.next','/caddy/Caddyfile');
 await docker.getContainer('zh-caddy').kill({signal:'SIGUSR1'});
}
export async function imageFor(runtime:string,pkgs:string[]){
 const base=`zawertun/${runtime}:local`;
 if(!pkgs.length)return base;
 const tag=`zawertun/${runtime}:pkg-${createHash('sha256').update(pkgs.join(',')).digest('hex').slice(0,16)}`;
 try{await docker.getImage(tag).inspect();return tag;}catch{}
 const pack=tar.pack();pack.entry({name:'Dockerfile'},`FROM ${base}\nLABEL zawertun.package-image="true"\nUSER root\nRUN apk add --no-cache ${pkgs.join(' ')}\nUSER 1000:1000\n`);pack.finalize();
 const stream=await docker.buildImage(pack as unknown as NodeJS.ReadableStream,{t:tag,rm:true,forcerm:true,memory:512*1024*1024});
 await new Promise<void>((resolve,reject)=>docker.modem.followProgress(stream,(err:any,output:any[])=>{if(err||output?.some(x=>x.error))reject(new Error('Package image build failed'));else resolve();}));return tag;
}
export async function createRuntime(p:any,pkgs:string[]=[],{start=true}={}){
 const net=await docker.getNetwork(nname(p.id)).inspect().catch(()=>null);
 if(!net)await docker.createNetwork({Name:nname(p.id),Internal:true,CheckDuplicate:true,Options:{'com.docker.network.bridge.name':'zh'+p.id.replaceAll('-','').slice(0,10)},Labels:{'zawertun.project':p.id}});
 for(const name of ['zh-caddy','zh-mariadb']){try{await docker.getNetwork(nname(p.id)).connect({Container:name,EndpointConfig:{Aliases:name==='zh-mariadb'?['database']:[]}});}catch(e:any){if(!String(e.message).includes('already exists'))throw e;}}
 const image=await imageFor(p.runtime,pkgs);
 const c=await docker.createContainer({name:cname(p.id),Image:image,Hostname:p.slug,User:'1000:1000',WorkingDir:'/var/www/html',Env:['HOME=/var/www/html',`PS1=project@${p.slug}:/var/www/html$ `],Labels:{'zawertun.project':p.id,'zawertun.owner':p.user_id},HostConfig:{NetworkMode:nname(p.id),Binds:[`/opt/zawertun-host/data/projects/${p.id}:/var/www/html:rw`],ReadonlyRootfs:true,CapDrop:['ALL'],SecurityOpt:['no-new-privileges:true'],Memory:p.memory_mb*1024*1024,MemorySwap:p.memory_mb*1024*1024,NanoCpus:Math.floor(config.PROJECT_CPU*1e9),PidsLimit:config.PROJECT_PIDS,Tmpfs:{'/tmp':'rw,noexec,nosuid,nodev,size=32m,uid=1000,gid=1000'},LogConfig:logConfig,RestartPolicy:{Name:'unless-stopped'}}});
 if(start){
  await c.start();
  await new Promise(resolve=>setTimeout(resolve,800));
  if(!(await c.inspect()).State.Running)throw new Error('Project runtime failed to start');
 }
await db.update(projects).set({container_id:c.id}).where(eq(projects.id,p.id));
}
export async function runningSlot(){const rows=await docker.listContainers({filters:JSON.stringify({label:['zawertun.project'],status:['running']})});if(rows.filter(x=>!x.Names.some(n=>n.includes('sftp'))).length>=config.MAX_RUNNING)throw Object.assign(new Error('Global running project limit reached'),{statusCode:409});}
export async function removeRuntime(id:string){const c=docker.getContainer(cname(id));await c.remove({force:true}).catch((e:any)=>{if(e.statusCode!==404)throw e});}
export async function setupSftp(p:any,key:string,{start=true}={}){
 if(!start&&!p.sftp_port)throw new Error('A saved SFTP port is required for restoration');
 await docker.getContainer('zh-sftp-'+p.id).remove({force:true}).catch((e:any)=>{if(e.statusCode!==404)throw e});
 const volumeName='zh-sshkeys-'+p.id;
 await docker.createVolume({Name:volumeName});
 const c=await docker.createContainer({name:'zh-sftp-'+p.id,Image:'zawertun/sftp:local',Env:[`PUBLIC_KEY=${key}`],Labels:{'zawertun.project':p.id},ExposedPorts:{'2222/tcp':{}},HostConfig:{NetworkMode:process.env.ZAWERTUN_NATIVE_SFTP_NETWORK==='zawertun-sftp'?'zawertun-sftp':'zawertun-egress',Binds:[`/opt/zawertun-host/data/projects/${p.id}:/srv/files:rw`,`${volumeName}:/keys`],ReadonlyRootfs:true,CapDrop:['ALL'],CapAdd:['CHOWN','DAC_OVERRIDE','SETUID','SETGID','SYS_CHROOT'],SecurityOpt:['no-new-privileges:true'],Memory:32*1024*1024,MemorySwap:32*1024*1024,NanoCpus:100000000,PidsLimit:24,Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m'},PortBindings:{'2222/tcp':[{HostIp:'127.0.0.1',HostPort:p.sftp_port?String(p.sftp_port):''}]},LogConfig:logConfig,RestartPolicy:{Name:'unless-stopped'}}});
 let port=p.sftp_port;
 if(start){
  try{
   await c.start();
   const info=await c.inspect();
   const published=info.NetworkSettings?.Ports?.['2222/tcp']?.[0]?.HostPort;
   port=Number(published);
   if(!info.State?.Running||!Number.isInteger(port)||port<1024||port>65535)throw new Error('SFTP failed to publish a loopback port');
   await db.update(projects).set({sftp_port:port}).where(eq(projects.id,p.id));
  }catch(error){
   await c.remove({force:true}).catch(()=>{});
   throw error;
  }
 }
 return {port,user:'project',host:'127.0.0.1',path:'/files'};
}
export async function stopSftp(id:string){await docker.getContainer('zh-sftp-'+id).stop({t:3}).catch((e:any)=>{if(![304,404].includes(e.statusCode))throw e});}
