// Executed in the production backend image. The only Docker interface here
// is the policy broker's Unix socket. Use generated credentials and no DB.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {existsSync} from 'node:fs';

const [id,other,phase]=process.argv.slice(2);
for(const value of [id,other])assert.match(value,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
assert.notEqual(id,other);
assert.equal(process.env.ZAWERTUN_DISPOSABLE_STACK,'true');
assert.equal(existsSync('/var/run/docker.sock'),false);
for(const key of ['PG_PASSWORD','PG_ADMIN_PASSWORD','MYSQL_ROOT_PASSWORD','ADMIN_DB_PASSWORD','ENCRYPTION_KEY'])
 process.env[key]=randomBytes(32).toString('hex');
const {ensureNet2Ftp,net2ftpInstance,stopNet2Ftp}=await import('./src/net2ftp.ts');
const {docker}=await import('./src/dockerClient.ts');
const start=project=>ensureNet2Ftp({id:project,runtime:'php',execution_mode:'docker',status:'running'},{maxRunning:2});
const network=(project,role)=>docker.getNetwork('zh-n2f-'+(role==='ingress'?'in-':'')+project);
const caddy=()=>docker.getContainer('zh-caddy').inspect();
const denied=error=>error.statusCode===403;
const absent=error=>error.statusCode===404;
async function connect(project){
 const ingress=network(project,'ingress');
 await ingress.connect({Container:'zh-caddy'});
 assert.ok((await caddy()).NetworkSettings.Networks['zh-n2f-in-'+project]);
 const privateNet=network(project,'private');
 await assert.rejects(privateNet.connect({Container:'zh-caddy'}),denied);
 assert.equal(Object.keys((await privateNet.inspect()).Containers).length,3);
 assert.equal(Object.keys((await ingress.inspect()).Containers).length,2);
}
async function remove(project){
 await stopNet2Ftp(project);
 assert.equal(await net2ftpInstance(project),null);
 assert.equal(existsSync('/run/zawertun-net2ftp-secrets/'+project),false);
 assert.equal((await caddy()).NetworkSettings.Networks['zh-n2f-in-'+project],undefined);
 for(const role of ['private','ingress'])await assert.rejects(network(project,role).inspect(),absent);
 for(const key of ['zh-n2f-','zh-n2f-sftp-','zh-n2f-gateway-'])await assert.rejects(docker.getContainer(key+project).inspect(),absent);
 await assert.rejects(docker.getVolume('zh-n2f-keys-'+project).inspect(),absent);
 assert.equal(await stopNet2Ftp(project),false);
}
if(phase==='start'){
 await Promise.all([start(id),start(other)]);
 for(const project of [id,other]){
  const before=await net2ftpInstance(project);
  assert.ok(before);
  await start(project);
  assert.equal(await net2ftpInstance(project),before);
  await connect(project);
 }
 const peer=await docker.getContainer('zh-n2f-'+other).inspect();
 await assert.rejects(network(id,'private').connect({Container:peer.Id,EndpointConfig:{Aliases:['net2ftp']}}),denied);
}else if(phase==='recreate'){
 const current=await net2ftpInstance(id),peer=await net2ftpInstance(other);
 assert.ok(current&&peer);
 const app=docker.getContainer('zh-n2f-'+id);
 await app.stop({t:2});
 assert.equal(await net2ftpInstance(id),null);
 await app.start();
 const restarted=await net2ftpInstance(id);
 assert.ok(restarted&&current!==restarted);
 await remove(id);
 assert.equal(await net2ftpInstance(other),peer);
 await start(id);await connect(id);
 assert.notEqual(await net2ftpInstance(id),restarted);
}else if(phase==='recover'){
 const before=await net2ftpInstance(id),peer=await net2ftpInstance(other);
 assert.ok(before&&peer);
 // Fail just the SFTP companion while the app and gateway remain up.
 await docker.getContainer('zh-n2f-sftp-'+id).stop({t:2});
 assert.equal(await net2ftpInstance(id),null);
 assert.equal(await net2ftpInstance(other),peer);
 await start(id);
 await connect(id);
 const after=await net2ftpInstance(id);
 assert.ok(after&&after!==before);
 assert.equal(await net2ftpInstance(other),peer);
}else{
 assert.equal(phase,'remove');
 await remove(id);await remove(other);
}
console.log('PASS broker lifecycle',phase);
