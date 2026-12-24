// Actual component integration, not full hosting/300-user or HDD performance proof.
// This file imports neither runtime.ts/config.ts nor any installation .env file.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {readFile,writeFile,lstat} from 'node:fs/promises';
import path from 'node:path';
import Docker from '../apps/backend/node_modules/dockerode/lib/docker.js';
import postgres from '../apps/backend/node_modules/postgres/src/index.js';
import {quotaSchema} from '../apps/backend/test/quotaFixture.js';
import {RuntimeConfigurationStore,runtimeConfigurationMigration} from '../apps/backend/src/runtimeConfiguration.js';
import {provisionNativeSftp} from '../apps/backend/src/nativeSftp.js';
import {SftpConfigurationStore,sftpConfigurationMigration} from '../apps/backend/src/sftpConfiguration.js';

if(process.env.GITHUB_ACTIONS!=='true'||process.env.CI!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||process.env.ZAWERTUN_DISPOSABLE_DOCKER_TESTS!=='1'||process.geteuid?.()!==0){
 console.error('Explicit disposable GitHub-hosted root component fixture required');process.exit(64);
}
const run=promisify(execFile),uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,hex=/^[0-9a-f]{64}$/;
const label='zawertun.disposable-native-sftp';
let phase='fixture validation';
const required=(name:string)=>{const value=process.env[name];assert.ok(value,`missing fixture setting ${name}`);return value;};
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function retry<T>(action:()=>Promise<T>):Promise<T>{
 for(let attempt=0;attempt<30;attempt++){try{return await action();}catch{await sleep(250);}}
 throw new Error('Bounded fixture readiness failed');
}
async function main(){
 const token=required('ZH_NATIVE_TOKEN'),project=required('ZH_NATIVE_PROJECT'),owner=required('ZH_NATIVE_OWNER');
 assert.ok(uuid.test(token)&&uuid.test(project)&&uuid.test(owner));
 const directory=required('ZH_NATIVE_DIRECTORY');assert.equal(path.dirname(directory),'/tmp');assert.ok(path.basename(directory).startsWith('zh-native-sftp-'));
 const directoryInfo=await lstat(directory);assert.ok(directoryInfo.isDirectory()&&!directoryInfo.isSymbolicLink()&&(directoryInfo.mode&0o777)===0o700);
 assert.equal((await readFile(path.join(directory,'.native-sftp-token'),'utf8')).trim(),token);
 const projectDirectory=`/opt/zawertun-host/data/projects/${project}`;
 const marker=`/opt/zawertun-host/data/.native-sftp-${project}`;
 const markerInfo=await lstat(marker);assert.ok(markerInfo.isFile()&&!markerInfo.isSymbolicLink()&&markerInfo.uid===0&&markerInfo.nlink===1&&(markerInfo.mode&0o777)===0o600);
 assert.equal((await readFile(marker,'utf8')).trim(),`${token}:${project}`);
 const projectInfo=await lstat(projectDirectory);assert.ok(projectInfo.isDirectory()&&!projectInfo.isSymbolicLink()&&projectInfo.uid===1000&&projectInfo.gid===1000);
 const raw=new Docker({socketPath:'/var/run/docker.sock',timeout:15000});
 const brokerId=required('ZH_NATIVE_BROKER_ID'),postgresId=required('ZH_NATIVE_POSTGRES_ID');assert.ok(hex.test(brokerId)&&hex.test(postgresId));
 for(const id of [brokerId,postgresId]){const inspected=await raw.getContainer(id).inspect();assert.equal(inspected.Config.Labels?.[label],token);assert.equal(inspected.Id,id);assert.equal(inspected.State.Running,true);}
 const pgInfo=await raw.getContainer(postgresId).inspect(),pgPort=Number(required('ZH_NATIVE_PG_PORT'));
 assert.ok(Number.isInteger(pgPort)&&pgPort>=1024&&pgPort<=65535);
 assert.deepEqual(pgInfo.NetworkSettings.Ports?.['5432/tcp'],[{HostIp:'127.0.0.1',HostPort:String(pgPort)}]);
 const socketVolume=await raw.getVolume(required('ZH_NATIVE_SOCKET_VOLUME')).inspect();assert.equal(socketVolume.Labels?.[label],token);
 const socket=path.join(socketVolume.Mountpoint,'runtime.sock');assert.equal(socket,required('ZH_NATIVE_SOCKET'));
 const socketInfo=await lstat(socket);assert.ok(socketInfo.isSocket()&&socketInfo.uid===0);
 const docker=new Docker({socketPath:socket,timeout:15000});
 const approved=await raw.getImage('zawertun/sftp:local').inspect();assert.equal(approved.Config.Labels?.[label],token);assert.equal(approved.Id,required('ZH_NATIVE_IMAGE_ID'));
 const approvedNetwork=await raw.getNetwork('zawertun-sftp').inspect();assert.equal(approvedNetwork.Labels?.[label],token);assert.equal(approvedNetwork.Id,required('ZH_NATIVE_NETWORK_ID'));
 const key1=path.join(directory,'key1'),key2=path.join(directory,'key2');
 for(const key of [key1,key2]){const info=await lstat(key);assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1&&(info.mode&0o777)===0o600);}
 const publicKey1=(await readFile(key1+'.pub','utf8')).trim(),publicKey2=(await readFile(key2+'.pub','utf8')).trim();assert.notEqual(publicKey1,publicKey2);
 const sql=postgres({host:'127.0.0.1',port:pgPort,username:'zawertun',database:'zawertun',max:2,onnotice:()=>{},connect_timeout:5});
 try{
  phase='isolated PostgreSQL schema';
  const staticProject=required('ZH_STATIC_PROJECT');
  assert.match(staticProject,uuid);
  await sql.unsafe(quotaSchema);
  await sql.unsafe(sftpConfigurationMigration);
  await sql`insert into users(id,max_projects) values(${owner},2)`;
  await sql`insert into projects(id,user_id,runtime_uid,runtime,execution_mode,status,storage_mb,slug,sftp_port)
    values(${project},${owner},1000,'php','docker','running',1200,'ci-handoff',null),
          (${staticProject},${owner},23001,'static','static','running',1200,'ci-static',null)`;
  // Discovery checks all managed network references, including PHP.
  // Docker only supplies the full NetworkID after its first start.
  phase='prepare approved PHP for the maintenance handoff';
  const phpId=required('ZH_PHP_ID'),phpNetwork=required('ZH_PHP_NETWORK'),phpImage=required('ZH_PHP_IMAGE');
  const php=await raw.getContainer(phpId).inspect();
  assert.equal(php.Config.Labels?.[label],token);assert.equal(php.Name,'/zh-p-'+project);
  assert.equal(php.Image,phpImage);assert.equal(php.State.Running,false);
  await sql.unsafe(`ALTER TABLE projects ADD COLUMN container_id text, ADD COLUMN memory_mb integer DEFAULT 128;`);
  await sql.unsafe(runtimeConfigurationMigration);
  const projects=new RuntimeConfigurationStore(sql);
  const {generation}=await projects.begin(project,owner,{runtime:'php',slug:'ci-handoff',memoryMb:128,nanoCpus:250000000,pidsLimit:64,imageId:phpImage,networkId:phpNetwork});
  await docker.getContainer(phpId).start();
  await projects.complete(project,generation,phpId);
  const runningPhp=await raw.getContainer(phpId).inspect();
  assert.equal(runningPhp.NetworkSettings.Networks?.['zh-net-'+project]?.NetworkID,phpNetwork);
  const configurations=new SftpConfigurationStore(sql);
  const dependencies={docker,configurations,networkName:'zawertun-sftp',logConfig:{Type:'json-file',Config:{'max-size':'5m','max-file':'2'}}};
  phase='approved native SFTP provisioning';
  const first=await provisionNativeSftp({id:project,user_id:owner},publicKey1,{start:true},dependencies);
  let [record]=await sql`select * from project_sftp_configuration where project_id=${project}`;
  assert.equal(record.state,'applied');assert.equal(record.desired_public_key,publicKey1);assert.equal(record.applied_public_key,publicKey1);assert.equal(record.expected_image_id,approved.Id);assert.equal(record.expected_network_id,approvedNetwork.Id);assert.equal(record.port,first.port);
  assert.equal((await sql`select sftp_port from projects where id=${project}`)[0].sftp_port,first.port);
  let initialContainer=await raw.getContainer(record.container_id).inspect();assert.equal(initialContainer.Name,`/zh-sftp-${project}`);assert.equal(initialContainer.State.Running,true);assert.equal(initialContainer.HostConfig.ReadonlyRootfs,true);assert.equal(initialContainer.HostConfig.Memory,32*1024*1024);assert.equal(initialContainer.Config.Labels?.['zawertun.project'],project);
  phase='real Rust executable rejects legacy restart policy';
  const auditBinary=required('ZH_NATIVE_RUST_AUDIT_BIN');assert.equal(auditBinary,path.resolve('rust/target/debug/zawertun-runtime-inspector'));
  const auditInfo=await lstat(auditBinary);assert.ok(auditInfo.isFile()&&!auditInfo.isSymbolicLink()&&(auditInfo.mode&0o111)!==0);
  async function audit(expectedError?:string){
   const options={timeout:60000,killSignal:'SIGKILL' as const,maxBuffer:65536,env:{...process.env,
    ZAWERTUN_EXPERIMENTAL_RUNTIME:'1',ZAWERTUN_AUDIT_DATABASE_URL:`postgres://zawertun@127.0.0.1:${pgPort}/zawertun?sslmode=disable`,
    ZAWERTUN_AUDIT_SFTP_IMAGE_ID:approved.Id,ZAWERTUN_AUDIT_APPARMOR_PROFILE:'docker-default',
    ZAWERTUN_AUDIT_PROJECTS_ROOT:'/opt/zawertun-host/data/projects',ZAWERTUN_AUDIT_SECRETS_ROOT:'/opt/zawertun-host/data/net2ftp-secrets'}};
   try{
    const result=await run(auditBinary,['--audit-native-sftp','/var/run/docker.sock'],options);
    assert.equal(expectedError,undefined,'audit unexpectedly accepted unsafe configuration');
    assert.match(result.stdout,/native_sftp_metadata_verified=1 running=1 writer_ready=false host_attestation=false/);
    assert.ok(!result.stdout.includes(publicKey1)&&!result.stdout.includes(publicKey2));
   }catch(error){
    const result=error as {code?:number;stderr?:string;stdout?:string};
    if(!expectedError||result.code!==1||!String(result.stderr).includes(expectedError)){
     const category=String(result.stderr).match(/Profile\((?:Policy|Identity|State|Resources|Image|Isolation|Command|Mounts|Network|Restart|Logs)\)|UnsupportedNetwork|AccountState|NeedsRecovery|InvalidPolicy|Capacity|Database|Unstable|Reference|Unavailable|Volume|Network|Changed|Identity|Limit|Image|Environment/)?.[0]??'UNCLASSIFIED';
     console.error(`Rust native SFTP audit rejected category=${category}; raw output suppressed`);
     if(category==='Profile(Network)'){
      const bindings=initialContainer.HostConfig.PortBindings?.['2222/tcp'];
      const networks=initialContainer.NetworkSettings.Networks??{};
      console.error(`Owned fixture network checks=${JSON.stringify({networkModeMatches:initialContainer.HostConfig.NetworkMode==='zawertun-sftp',publishAllPorts:initialContainer.HostConfig.PublishAllPorts===true,linksCount:initialContainer.HostConfig.Links?.length??0,extraHostsCount:initialContainer.HostConfig.ExtraHosts?.length??0,networkCount:Object.keys(networks).length,networkIdMatches:networks['zawertun-sftp']?.NetworkID===approvedNetwork.Id,bindingCount:bindings?.length??0,loopbackBinding:bindings?.[0]?.HostIp==='127.0.0.1',bindingPinned:bindings?.[0]?.HostPort===String(first.port),dynamicBinding:['','0'].includes(bindings?.[0]?.HostPort??'other')})}; addresses/IDs suppressed`);
     }
     if(category==='Profile(Mounts)'){
      const modes=(initialContainer.Mounts??[]).map(mount=>({type:['bind','volume'].includes(mount.Type??'')?mount.Type:'other',destination:['/keys','/srv/files'].includes(mount.Destination??'')?mount.Destination:'other',mode:['','rw','ro','z','rw,z','ro,z'].includes(mount.Mode??'other')?mount.Mode:'other',writable:mount.RW===true,propagation:['','rprivate','private'].includes(mount.Propagation??'other')?mount.Propagation:'other'}));
      console.error(`Owned fixture mount mode categories=${JSON.stringify(modes)}; sources suppressed`);
     }
     throw new Error('Rust executable audit did not return expected result');
    }
    assert.ok(!String(result.stderr).includes(publicKey1)&&!String(result.stderr).includes(publicKey2));
   }
  }
  await audit('Profile(Restart)');
  // Only this positively identified disposable container is changed. The Rust
  // executable itself remains read-only and cannot normalize a legacy policy.
  phase='real Rust executable independent native SFTP policy verification';
  await raw.getContainer(record.container_id).update({RestartPolicy:{Name:'no'}});
  initialContainer=await raw.getContainer(record.container_id).inspect();
  const requestedPort=initialContainer.HostConfig.PortBindings?.['2222/tcp']?.[0]?.HostPort;
  if(requestedPort===''||requestedPort==='0'){
   phase='real Rust executable rejects dynamic SFTP binding';
   await audit('Profile(Network)');
   // The existing authorized workflow now has a saved port and recreates the
   // fixture with that explicit binding. The read-only audit does not repair it.
   phase='existing SFTP workflow reconstructs explicit saved-port binding';
   const pinned=await provisionNativeSftp({id:project,user_id:owner},publicKey1,{start:true},dependencies);
   assert.equal(pinned.port,first.port);
   [record]=await sql`select * from project_sftp_configuration where project_id=${project}`;
   initialContainer=await raw.getContainer(record.container_id).inspect();
   assert.equal(initialContainer.Id,record.container_id);assert.equal(initialContainer.Image,approved.Id);assert.equal(initialContainer.Name,`/zh-sftp-${project}`);assert.equal(initialContainer.Config.Labels?.['zawertun.project'],project);assert.equal(record.owner_id,owner);assert.equal(initialContainer.State.Running,true);
   assert.equal(initialContainer.HostConfig.PortBindings?.['2222/tcp']?.[0]?.HostPort,String(first.port));
   await raw.getContainer(record.container_id).update({RestartPolicy:{Name:'no'}});
  }
  phase='real Rust executable verifies fixed native SFTP policy repeatedly';
  for(let attempt=0;attempt<5;attempt++)await audit();
  phase='real Rust executable rejects persisted key drift';
  await sql`update project_sftp_configuration set desired_public_key=${publicKey2},applied_public_key=${publicKey2} where project_id=${project}`;
  await audit('Profile(Command)');
  await sql`update project_sftp_configuration set desired_public_key=${publicKey1},applied_public_key=${publicKey1} where project_id=${project}`;
  phase='real Rust executable rejects uncertain policy';
  await sql`update project_sftp_configuration set state='uncertain' where project_id=${project}`;
  await audit('NeedsRecovery');
  await sql`update project_sftp_configuration set state='applied' where project_id=${project}`;
  phase='real Rust executable verifies restored policy after uncertainty';
  await audit();
  const volumeName=`zh-sshkeys-${project}`;
  const volume=await raw.getVolume(volumeName).inspect();assert.equal(volume.Labels?.[label],token);assert.equal(volume.Driver,'local');
  const hostKeyPath=path.join(volume.Mountpoint,'ssh_host_ed25519_key.pub');
  const hostPublicKey=await retry(async()=>{const info=await lstat(hostKeyPath);assert.ok(info.isFile()&&!info.isSymbolicLink()&&info.uid===0&&info.nlink===1);return (await readFile(hostKeyPath,'utf8')).trim();});
  const [hostType,hostBody]=hostPublicKey.split(/\s+/);assert.equal(hostType,'ssh-ed25519');assert.ok(/^[A-Za-z0-9+/]+=*$/.test(hostBody));
  const knownHosts=path.join(directory,'known_hosts');await writeFile(knownHosts,`[127.0.0.1]:${first.port} ${hostType} ${hostBody}\n`,{mode:0o600});
  const batch=path.join(directory,'transfer.batch'),probe=path.join(directory,'probe.batch');
  const upload=path.join(directory,'upload.bin'),download=path.join(directory,'download.bin'),secondDownload=path.join(directory,'download-after-rotation.bin');
  const payload=randomBytes(65536);await writeFile(upload,payload,{mode:0o600});await writeFile(probe,'pwd\nquit\n',{mode:0o600});
  await writeFile(batch,`put ${upload} /files/native-fixture.bin\nget /files/native-fixture.bin ${download}\nquit\n`,{mode:0o600});
  async function sftp(key:string,batchFile:string,denied=false,outside=false){
   const args=['-F','/dev/null','-P',String(first.port),'-i',key,'-b',batchFile,'-oBatchMode=yes','-oIdentitiesOnly=yes','-oIdentityAgent=none','-oPreferredAuthentications=publickey','-oPasswordAuthentication=no','-oKbdInteractiveAuthentication=no','-oNumberOfPasswordPrompts=0','-oStrictHostKeyChecking=yes',`-oUserKnownHostsFile=${knownHosts}`,'-oGlobalKnownHostsFile=/dev/null','-oConnectionAttempts=1','-oConnectTimeout=3','-oControlMaster=no','-oControlPath=none','-oLogLevel=ERROR','project@127.0.0.1'];
   try{await run('sftp',args,{timeout:15000,killSignal:'SIGKILL',maxBuffer:65536});if(denied||outside)throw new Error('Unexpected successful restricted operation');}
   catch(error){if(outside&&/(?:not found|No such file|Permission denied)/.test(String((error as {stderr?:string}).stderr))&&!/publickey/.test(String((error as {stderr?:string}).stderr)))return;if(denied&&/Permission denied \([^)]*publickey[^)]*\)/.test(String((error as {stderr?:string}).stderr)))return;throw new Error('SFTP fixture authentication or transfer failed');}
  }
  phase='real SFTP upload and download';
  await retry(()=>sftp(key1,probe));await sftp(key1,batch);assert.deepEqual(await readFile(download),payload);assert.deepEqual(await readFile(path.join(projectDirectory,'native-fixture.bin')),payload);
  const uploaded=await lstat(path.join(projectDirectory,'native-fixture.bin'));assert.equal(uploaded.uid,1000);assert.equal(uploaded.gid,1000);
  phase='chroot file isolation';
  const escape=path.join(directory,'outside-chroot.bin'),escapeBatch=path.join(directory,'outside.batch');
  await writeFile(escapeBatch,`get /etc/passwd ${escape}\nquit\n`,{mode:0o600});
  await sftp(key1,escapeBatch,false,true);await assert.rejects(readFile(escape),{code:'ENOENT'});await sftp(key1,probe);
  phase='wrong-key denial before rotation';await sftp(key2,probe,true);
  phase='SFTP key rotation';
  const rotated=await provisionNativeSftp({id:project,user_id:owner},publicKey2,{start:true},dependencies);assert.equal(rotated.port,first.port);
  const [next]=await sql`select * from project_sftp_configuration where project_id=${project}`;
  assert.equal(next.state,'applied');assert.notEqual(next.generation,record.generation);assert.notEqual(next.container_id,record.container_id);assert.equal(next.applied_public_key,publicKey2);assert.equal(next.expected_image_id,approved.Id);assert.equal(next.expected_network_id,approvedNetwork.Id);assert.equal(next.port,first.port);
  assert.equal((await sql`select sftp_port from projects where id=${project}`)[0].sftp_port,first.port);
  const retained=await raw.getVolume(volumeName).inspect();assert.equal(retained.Name,volume.Name);assert.equal(retained.Mountpoint,volume.Mountpoint);assert.equal(retained.Labels?.[label],token);assert.equal((await readFile(hostKeyPath,'utf8')).trim(),hostPublicKey);
  phase='real rotated-key authentication and preserved files';
  await retry(()=>sftp(key2,probe));await writeFile(batch,`get /files/native-fixture.bin ${secondDownload}\nquit\n`,{mode:0o600});await sftp(key2,batch);assert.deepEqual(await readFile(secondDownload),payload);
  phase='old-key denial after rotation';await sftp(key1,probe,true);
  phase='saved-port stopped restoration';
  await docker.getContainer(next.container_id).remove({force:true});
  const restored=await provisionNativeSftp({id:project,user_id:owner},publicKey2,{start:false},dependencies);assert.equal(restored.port,first.port);
  const [restoredRecord]=await sql`select * from project_sftp_configuration where project_id=${project}`;
  assert.equal(restoredRecord.state,'applied');assert.equal(restoredRecord.applied_public_key,publicKey2);assert.equal(restoredRecord.port,first.port);assert.notEqual(restoredRecord.container_id,next.container_id);assert.notEqual(restoredRecord.generation,next.generation);
  const stopped=await raw.getContainer(restoredRecord.container_id).inspect();assert.equal(stopped.State.Running,false);assert.equal(stopped.State.Status,'created');assert.equal(stopped.Image,approved.Id);assert.equal(stopped.HostConfig.PortBindings?.['2222/tcp']?.[0]?.HostPort,String(first.port));
  assert.equal((await readFile(hostKeyPath,'utf8')).trim(),hostPublicKey);
  phase='explicitly starting restored SFTP';
  await docker.getContainer(restoredRecord.container_id).start();
  const resumed=await raw.getContainer(restoredRecord.container_id).inspect();assert.equal(resumed.State.Running,true);assert.equal(resumed.NetworkSettings.Networks?.['zawertun-sftp']?.NetworkID,approvedNetwork.Id);
  await retry(()=>sftp(key2,probe));await sftp(key2,batch);assert.deepEqual(await readFile(secondDownload),payload);await sftp(key1,probe,true);
  assert.equal((await readFile(hostKeyPath,'utf8')).trim(),hostPublicKey);
  for(const direction of ['abort','apply']){
   phase='real broker drain, ext4 quota '+direction+' and recovery';
   try{
    const handoff=await run('python3',['-B','tests/quota_runtime_docker.py',direction],{timeout:550000,maxBuffer:16384});
    assert.equal(handoff.stdout.trim(),'handoff_ok');
   }catch(error){
    const lines=[...String((error as {stderr?:string}).stderr).matchAll(/(?:quota_[a-z_]+|shared_account_storage|account_quota_[a-z_]+)\.py", line (\d+)/g)];
    const reason=String((error as {stderr?:string}).stderr).match(/PoolRecoveryRequired: (Active Docker scopes remain|Stop all Docker containers before offline migration|Docker live-restore tasks remain active|Docker service state is unknown or transitioning|Stop storage broker before migration)$/m);
    console.error('Maintenance lab failure at fixture/runtime lines',lines.map(match=>match[1]).join(','),reason?.[1]??'details suppressed');
    throw error;
   }
   phase='SFTP after '+direction;
   await retry(()=>sftp(key2,probe));
   const recovered=path.join(directory,direction+'-recovered.bin');
   await writeFile(batch,`get /files/native-fixture.bin ${recovered}\nquit\n`,{mode:0o600});
   await sftp(key2,batch);assert.deepEqual(await readFile(recovered),payload);await sftp(key1,probe,true);
   assert.equal((await readFile(hostKeyPath,'utf8')).trim(),hostPublicKey);
  }
  console.log('Verified real maintenance drain, account and memory policy refusal, two-site pre-SQL cancellation at 1200 MiB then migration to 512 MiB, PostgreSQL and PHP restart and SFTP file recovery with pinned host key');
  console.log('Verified real Rust executable SFTP policy audit (read-only metadata, not writer readiness), native SFTP provisioning, PostgreSQL policy, SSH transfer/key rotation, preserved files/host key and stopped restore-mode resume (component test only)');
 }finally{await sql.end({timeout:5});}
}
main().catch(error=>{const code=typeof error?.code==='string'&&/^(?:SFTP_[A-Z_]+|ERR_ASSERTION|ECONNREFUSED|ETIMEDOUT|[0-9A-Z]{5})$/.test(error.code)?error.code:'UNCLASSIFIED';const status=Number.isInteger(error?.statusCode)?error.statusCode:'none';console.error(`Native SFTP fixture failed during ${phase}; code=${code} status=${status}; raw errors/keys suppressed`);process.exitCode=1;});
