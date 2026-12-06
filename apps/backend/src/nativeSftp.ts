import type Docker from 'dockerode';
import {sftpPublicKey,type SftpConfigurationStore} from './sftpConfiguration.js';

type Container={id:string;start():Promise<unknown>;inspect():Promise<Docker.ContainerInspectInfo>;remove(options:{force:boolean}):Promise<unknown>};
type Client={
 getImage(name:string):{inspect():Promise<{Id:string}>};
 getNetwork(name:string):{inspect():Promise<{Id:string;Name:string;Driver:string;Internal:boolean;Options?:Record<string,string>}>};
 getContainer(name:string):{remove(options:{force:boolean}):Promise<unknown>};
 createVolume(options:{Name:string}):Promise<unknown>;
 createContainer(options:Docker.ContainerCreateOptions):Promise<Container>;
};
type Store=Pick<SftpConfigurationStore,'begin'|'complete'|'uncertain'>;
const image=/^sha256:[0-9a-f]{64}$/;
const identifier=/^[0-9a-f]{64}$/;
function failure(statusCode:number,code:string){return Object.assign(new Error(code),{statusCode,code});}

/** Real provisioning workflow. Dependencies are fixed by runtime.ts, never
 * supplied by a tenant. Stored image/network policy comes from independent
 * approved-name lookups; container Env is never used to reconstruct a key. */
export async function provisionNativeSftp(
 project:{id:string;user_id:string},publicKey:string,
 {start=true}:{start?:boolean},
 {docker,configurations,networkName,logConfig}:{docker:Client;configurations:Store;networkName:string;logConfig:{Type:string;Config:Record<string,string>}},
){
 const parsed=sftpPublicKey.safeParse(publicKey);
 if(!parsed.success)throw failure(400,'SFTP_KEY_INVALID');
 const key=parsed.data;
 if(!['zawertun-sftp','zawertun-egress'].includes(networkName))throw failure(503,'SFTP_POLICY_UNAVAILABLE');
 let approved:{Id:string},network:{Id:string;Name:string;Driver:string;Internal:boolean;Options?:Record<string,string>};
 try{approved=await docker.getImage('zawertun/sftp:local').inspect();network=await docker.getNetwork(networkName).inspect();}
 catch{throw failure(503,'SFTP_POLICY_UNAVAILABLE');}
 if(!image.test(approved.Id)||!identifier.test(network.Id)||network.Name!==networkName||network.Driver!=='bridge'||network.Internal!==false
   ||(networkName==='zawertun-sftp'&&(network.Options?.['com.docker.network.bridge.enable_icc']!=='false'||network.Options?.['com.docker.network.bridge.name']!=='zh-sftp'))){
  throw failure(503,'SFTP_POLICY_UNAVAILABLE');
 }
 const operation=await configurations.begin(project.id,project.user_id,key,approved.Id,networkName,{restore:!start,networkId:network.Id});
 let created:Container|undefined,completing=false,ownedCreated=false;
 try{
  await docker.getContainer('zh-sftp-'+project.id).remove({force:true}).catch((error:{statusCode?:number})=>{if(error.statusCode!==404)throw error;});
  const volumeName='zh-sshkeys-'+project.id;
  await docker.createVolume({Name:volumeName});
  created=await docker.createContainer({name:'zh-sftp-'+project.id,Image:'zawertun/sftp:local',Env:[`PUBLIC_KEY=${key}`],Labels:{'zawertun.project':project.id},ExposedPorts:{'2222/tcp':{}},HostConfig:{NetworkMode:networkName,Binds:[`/opt/zawertun-host/data/projects/${project.id}:/srv/files:rw`,`${volumeName}:/keys`],ReadonlyRootfs:true,CapDrop:['ALL'],CapAdd:['CHOWN','DAC_OVERRIDE','SETUID','SETGID','SYS_CHROOT'],SecurityOpt:['no-new-privileges:true'],Memory:32*1024*1024,MemorySwap:32*1024*1024,NanoCpus:100000000,PidsLimit:24,Tmpfs:{'/tmp':'rw,nosuid,nodev,noexec,size=8m'},PortBindings:{'2222/tcp':[{HostIp:'127.0.0.1',HostPort:operation.port?String(operation.port):''}]},LogConfig:logConfig,RestartPolicy:{Name:'unless-stopped'}}});
  const info=await created.inspect();
  if(!identifier.test(created.id)||info.Id!==created.id
    ||info.Name!=='/zh-sftp-'+project.id||info.Config?.Labels?.['zawertun.project']!==project.id){
   throw failure(503,'SFTP_POLICY_DRIFT');
  }
  ownedCreated=true;
  if(info.Image!==approved.Id)throw failure(503,'SFTP_POLICY_DRIFT');
  let port=operation.port;
  if(start){
   await created.start();
   const running=await created.inspect();
   const binding=running.NetworkSettings?.Ports?.['2222/tcp'];
   port=Number(binding?.[0]?.HostPort);
   if(!running.State?.Running||running.Id!==created.id||running.Image!==approved.Id
     ||running.Name!=='/zh-sftp-'+project.id||running.Config?.Labels?.['zawertun.project']!==project.id
     ||running.NetworkSettings?.Networks?.[networkName]?.NetworkID!==network.Id
     ||binding?.length!==1||binding[0].HostIp!=='127.0.0.1'||!Number.isInteger(port)||port<1024||port>65535){
    throw failure(503,'SFTP_RUNTIME_UNCONFIRMED');
   }
  }
  if(!port)throw failure(503,'SFTP_RUNTIME_UNCONFIRMED');
  completing=true;
  await configurations.complete(project.id,operation.generation,created.id,port);
  return {port,user:'project',host:'127.0.0.1',path:'/files'};
 }catch(error){
  const code=(error as {code?:string})?.code;
  // A lost completion response may already have committed. Keep that container;
  // deleting it would turn a successful transaction into an orphaned DB record.
  const rejectedCompletion=['SFTP_CONFIGURATION_CONFLICT','SFTP_CONFIGURATION_NOT_FOUND','SFTP_CONFIGURATION_PROJECT_STATE','SFTP_CONFIGURATION_INVALID','SFTP_CONFIGURATION_ACCOUNT_BLOCKED'].includes(code??'');
  if(created&&ownedCreated&&(!completing||rejectedCompletion))await created.remove({force:true}).catch(()=>{});
  await configurations.uncertain(project.id,operation.generation).catch(()=>{});
  // Raw daemon/SQL errors can contain Env/key data. Never forward/log them.
  throw failure(503,'SFTP_CONFIGURATION_UNCERTAIN');
 }
}
