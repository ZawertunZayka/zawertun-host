import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
 containerIdentity,containerSpec,networkSpec,volumeSpec,execSpec,networkAttachment,logConfig,
 validatePackageBuild,packageImageBudget,
} from '../policy.mjs';

const id='123e4567-e89b-42d3-a456-426614174000';
const limits={memoryMb:128,cpu:0.25,pids:64,sftpNetwork:'zawertun-egress'};

test('package image accounting includes historical tags and labelled dangling images only once',()=>{
 const image=(Id,Size,extra={})=>({Id,Size,RepoTags:null,Labels:{'zawertun.package-image':'true'},...extra});
 const legacy=image('old',1024,{Labels:null,RepoTags:['zawertun/php:pkg-0123456789abcdef']});
 const dangling=image('dangling',2048);
 const unrelated=image('operator',1024**4,{Labels:null,RepoTags:['operator/private:latest']});
 assert.deepEqual(packageImageBudget([legacy,dangling,legacy,unrelated]),{count:2,bytes:3072});
 assert.deepEqual(packageImageBudget(Array.from({length:31},(_,index)=>image(String(index),1))),{count:31,bytes:31});
 assert.throws(()=>packageImageBudget(Array.from({length:32},(_,index)=>image(String(index),1))),{statusCode:409});
 assert.throws(()=>packageImageBudget([image('full',6*1024**3)]),{statusCode:409});
 for(const size of [undefined,NaN,Infinity,-1]){
  assert.throws(()=>packageImageBudget([image('unknown',size)]),{statusCode:409,message:'Package image inventory unavailable'});
 }
 assert.throws(()=>packageImageBudget(null),{statusCode:409});
});

import {projectSpec,net2ftpSpecs} from './fixtures.mjs';

test('container policy permits the existing project runtime template',()=>{
 const body=projectSpec();
 assert.deepEqual(containerSpec(body,body.name,limits),body);
});

test('Net2FTP permits all three isolated templates and rejects writable roots or foreign credentials',()=>{
 for(const body of net2ftpSpecs()){
  assert.deepEqual(containerSpec(body,body.name,limits),body);
  for(const mutate of [
   spec=>{spec.HostConfig.ReadonlyRootfs=false;},
   spec=>{spec.HostConfig.Memory=0;},
   spec=>{spec.HostConfig.MemorySwap=-1;},
   spec=>{spec.HostConfig.NetworkMode='zawertun-control';},
   spec=>{spec.Env.push('PASSWORD=do-not-pass-secrets-in-environment');},
  ]){
   const altered=structuredClone(body);mutate(altered);
   assert.throws(()=>containerSpec(altered,altered.name,limits),{statusCode:403});
  }
  if(body.NetworkingConfig){
   const altered=structuredClone(body);
   altered.NetworkingConfig.EndpointsConfig['zawertun-control']={};
   assert.throws(()=>containerSpec(altered,altered.name,limits),{statusCode:403});
  }
  if(body.HostConfig.Binds){
   const altered=structuredClone(body);
   altered.HostConfig.Binds=altered.HostConfig.Binds.map(bind=>bind.replace(id,'223e4567-e89b-42d3-a456-426614174000'));
   assert.throws(()=>containerSpec(altered,altered.name,limits),{statusCode:403});
  }
 }
 const sftp=net2ftpSpecs()[0];
 delete sftp.HostConfig.Tmpfs['/run/auth'];
 assert.throws(()=>containerSpec(sftp,sftp.name,limits),{statusCode:403});
});

test('container policy rejects host mounts, privilege, devices, namespaces and resources',()=>{
 const mutations=[
  spec=>{spec.HostConfig.Binds=['/:/host:rw'];},
  spec=>{spec.HostConfig.Privileged=true;},
  spec=>{spec.HostConfig.CapAdd=['SYS_ADMIN'];},
  spec=>{spec.HostConfig.Devices=[{PathOnHost:'/dev/sda',PathInContainer:'/dev/sda',CgroupPermissions:'rwm'}];},
  spec=>{spec.HostConfig.NetworkMode='host';},
  spec=>{spec.HostConfig.PidMode='host';},
  spec=>{spec.HostConfig.SecurityOpt=['seccomp=unconfined'];},
  spec=>{spec.HostConfig.Memory=0;},
  spec=>{spec.HostConfig.PidsLimit=-1;},
  spec=>{spec.HostConfig.LogConfig={Type:'local',Config:{}};},
  spec=>{spec.Image='alpine:latest';},
  spec=>{spec.User='0:0';},
  spec=>{spec.Labels['zawertun.project']='other-project';},
  spec=>{spec.HostConfig.PortBindings={'8080/tcp':[{HostIp:'0.0.0.0',HostPort:'80'}]};},
 ];
 for(const mutate of mutations){
  const body=projectSpec();mutate(body);
  assert.throws(()=>containerSpec(body,body.name,limits),{statusCode:403});
 }
});

test('a project-looking name without matching ownership labels is rejected',()=>{
 assert.throws(()=>containerIdentity({Name:`/zh-p-${id}`,Config:{Labels:{}}}),{statusCode:403});
 assert.throws(()=>containerIdentity({Name:'/zh-backend',Config:{Labels:{'zawertun.project':id}}}),{statusCode:403});
});

test('network and volume templates cannot select host drivers or external bridges',()=>{
 const network={Name:`zh-net-${id}`,Internal:true,CheckDuplicate:true,
  Options:{'com.docker.network.bridge.name':'zh'+id.replaceAll('-','').slice(0,10)},Labels:{'zawertun.project':id}};
 assert.deepEqual(networkSpec(network),network);
 assert.throws(()=>networkSpec({...network,Internal:false}),{statusCode:403});
 assert.throws(()=>networkSpec({...network,Driver:'macvlan'}),{statusCode:403});
 assert.throws(()=>volumeSpec({Name:`zh-sshkeys-${id}`,DriverOpts:{device:'/',o:'bind',type:'none'}}),{statusCode:403});
 assert.deepEqual(volumeSpec({Name:`zh-sshkeys-${id}`}),{Name:`zh-sshkeys-${id}`});
});

test('network attachments enforce project UUID and infrastructure endpoints',()=>{
 const network={Name:`zh-net-${id}`,Internal:true,Labels:{'zawertun.project':id}};
 const project={Name:`/zh-p-${id}`,Config:{Labels:{'zawertun.project':id}}};
 const target={Name:'/zh-mariadb'};
 networkAttachment(network,target,{Container:'zh-mariadb',EndpointConfig:{Aliases:['database']}});
 networkAttachment(network,project,{Container:'container-id'});
 assert.throws(()=>networkAttachment(network,{Name:'/zh-backend'},{Container:'zh-backend'}),{statusCode:403});
 assert.throws(()=>networkAttachment(network,project,{Container:'container-id',EndpointConfig:{Aliases:['backend']}}),{statusCode:403});
 const other={Name:'/zh-p-223e4567-e89b-42d3-a456-426614174000',Config:{Labels:{'zawertun.project':'223e4567-e89b-42d3-a456-426614174000'}}};
 assert.throws(()=>networkAttachment(network,other,{Container:'other'}),{statusCode:403});
});

test('only the Caddy validation command can run in infrastructure containers',()=>{
 const container={Name:'/zh-caddy'};
 const body={Cmd:['caddy','validate','--config','/etc/caddy/Caddyfile.next','--adapter','caddyfile'],AttachStdout:true,AttachStderr:true};
 assert.deepEqual(execSpec(container,body),body);
 assert.throws(()=>execSpec(container,{...body,Cmd:['/bin/sh']}),{statusCode:403});
 assert.throws(()=>execSpec({Name:'/zh-mariadb'},body),{statusCode:403});
});

test('package builds reject arbitrary archives and RUN instructions',()=>{
 const archive=Buffer.alloc(2048);
 archive.write('Dockerfile',0);
 archive.write('00000000100\0',124);
 archive.write('0',156);
 archive.write('FROM alpine\nRUN mount /dev/sda /host\n',512);
 assert.throws(()=>validatePackageBuild(archive,new URLSearchParams()),{statusCode:403});
});

test('WordPress exec accepts only the enabled local PHP image and fixed unprivileged CLI',()=>{
 const labels={'zawertun.project':id,'zawertun.approved-image-ref':'zawertun/php:local','zawertun.wordpress':'true'};
 const container={Name:'/zh-p-'+id,State:{Running:true},Config:{Labels:labels}};
 const spec={Cmd:['php','/usr/local/lib/zsti-install-wordpress.php'],User:'1000:1000',WorkingDir:'/var/www/html',
  AttachStdin:true,AttachStdout:true,AttachStderr:true,Tty:false};
 assert.deepEqual(execSpec(container,spec),spec);
 for(const change of [{User:'root'},{Cmd:['php','index.php']},{Tty:true},{Env:[]},{Privileged:true}])
  assert.throws(()=>execSpec(container,{...spec,...change}),{statusCode:403});
 for(const change of [{'zawertun.wordpress':'false'},{'zawertun.approved-image-ref':'zawertun/static:local'}])
  assert.throws(()=>execSpec({...container,Config:{Labels:{...labels,...change}}},spec),{statusCode:403});
});
