import https from 'node:https';
import http from 'node:http';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import WebSocket from '../apps/backend/node_modules/ws/index.js';

assert.equal(process.env.ZAWERTUN_DISPOSABLE_STACK,'true','This suite requires an explicitly disposable stack');
assert.ok(existsSync('/etc/zsti-disposable-test'),'The disposable-stack marker is missing');
const origin='https://localhost:8443';
const fixtureDir=mkdtempSync(path.join(tmpdir(),'zsti-integration-'));
const reportPath=path.join(fixtureDir,'results.md');
const credentialsPath=path.join(fixtureDir,'credentials.json');
const tag=randomBytes(4).toString('hex');
const results=[];
const creds={
 a:{username:'testa_'+tag,email:'a_'+tag+'@example.test',password:randomBytes(20).toString('hex')},
 b:{username:'testb_'+tag,email:'b_'+tag+'@example.test',password:randomBytes(20).toString('hex')},
};
function pass(name){results.push(name);console.log('PASS '+name);}
function docker(args,input){
 const result=spawnSync('docker',args,{input,encoding:'utf8',timeout:180000,maxBuffer:2*1024*1024});
 if(result.status!==0)throw new Error('Docker operation failed: '+result.stderr.slice(0,300));
 return result.stdout;
}
function request(url,{method='GET',body,cookie='',headers={}}={}){
 return new Promise((resolve,reject)=>{
  const data=body===undefined?undefined:JSON.stringify(body);
  const outgoing=https.request(url,{method,rejectUnauthorized:false,headers:{
   Origin:origin,Cookie:cookie,...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),...headers,
  },timeout:120000},response=>{
   let raw='';
   response.on('data',chunk=>{raw+=chunk});
   response.on('end',()=>{
    let decoded;
    try{decoded=JSON.parse(raw)}catch{decoded=raw}
    resolve({status:response.statusCode,body:decoded,headers:response.headers,cookie:response.headers['set-cookie']?.[0]?.split(';')[0]});
   });
  });
  outgoing.on('error',reject);
  outgoing.on('timeout',()=>outgoing.destroy(new Error('HTTP request timed out')));
  outgoing.end(data);
 });
}
const req=(pathname,options)=>request(origin+'/api'+pathname,options);
async function login(account){
 const response=await req('/auth/login',{method:'POST',body:{identifier:account.username,password:account.password}});
 assert.equal(response.status,200,'fixture login');
 assert.ok(response.cookie?.startsWith('__Host-zh='));
 account.cookie=response.cookie;
 return response.cookie;
}
async function web(host){
 return new Promise((resolve,reject)=>{
  const outgoing=http.get('http://127.0.0.1',{headers:{Host:host},timeout:30000},response=>{
   let body='';
   response.on('data',chunk=>{body+=chunk});
   response.on('end',()=>resolve({status:response.statusCode,body}));
  });
  outgoing.on('error',reject);
  outgoing.on('timeout',()=>outgoing.destroy(new Error('Origin request timed out')));
 });
}

const options=await req('/auth/options');
assert.equal(options.status,200);
assert.equal(options.body.mode,'legacy','Local credential isolation tests require legacy mode on the disposable stack');
assert.equal(options.body.registrationOpen,false);
assert.equal((await req('/auth/register',{method:'POST',body:creds.a})).status,403);
const health=await req('/health');
assert.equal(health.status,200,JSON.stringify(health.body));
assert.ok(Object.values(health.body).every(status=>status==='ok'));
pass('backend, PostgreSQL, MariaDB, runtime and storage health');

const limits=JSON.parse(docker(['exec','zh-backend','node','--import','tsx','--input-type=module','-e',
 "import {config} from './src/config.ts'; console.log(JSON.stringify({memory:config.PROJECT_MEMORY_MB,cpu:config.PROJECT_CPU,pids:config.PROJECT_PIDS,baseDomain:config.BASE_DOMAIN}));",
]));
const seed=`import {randomUUID} from 'node:crypto';
import argon2 from 'argon2';
import {db,sql} from './src/db.ts';
import {users} from './src/schema.ts';
import {config} from './src/config.ts';
import {CURRENT_TERMS_VERSION} from './src/terms.ts';
if(config.AUTH_MODE!=='legacy'||config.REGISTRATION_OPEN==='true')throw new Error('Fixture registration must remain closed');
for(const account of ${JSON.stringify([creds.a,creds.b])}){
 const {password,...profile}=account;
 await db.insert(users).values({id:randomUUID(),...profile,
  password_hash:await argon2.hash(password),email_verified:true,
  terms_version:CURRENT_TERMS_VERSION,terms_accepted_at:new Date(),max_projects:config.MAX_PROJECTS});
}
await sql.end();`;
docker(['exec','-i','zh-backend','node','--import','tsx','--input-type=module','-'],seed);
const A=await login(creds.a),B=await login(creds.b);
writeFileSync(credentialsPath,JSON.stringify(creds),{mode:0o600});
pass('two fixture accounts use secure sessions while public registration stays closed');
assert.equal((await req('/projects')).status,401);
assert.equal((await req('/projects',{cookie:A,method:'POST',headers:{Origin:'https://evil.example'},body:{}})).status,403);
pass('anonymous and cross-origin mutations are rejected');
assert.equal((await req('/admin',{cookie:B})).status,403);
assert.equal((await req('/admin/phpmyadmin',{cookie:B})).status,403);
pass('administration and shared database credentials require the administrator role');

const slugA='hello-'+tag,slugB='isolation-b-'+tag;
const responseA=await req('/projects',{cookie:A,method:'POST',body:{name:'PHP integration fixture',slug:slugA,runtime:'php'}});
assert.equal(responseA.status,201,JSON.stringify(responseA.body));
const pa=responseA.body;
const responseB=await req('/projects',{cookie:B,method:'POST',body:{name:'Static integration fixture',slug:slugB,runtime:'static',execution_mode:'docker'}});
assert.equal(responseB.status,201,JSON.stringify(responseB.body));
const pb=responseB.body;
Object.assign(creds.a,{project_id:pa.id,project_slug:slugA});
Object.assign(creds.b,{project_id:pb.id,project_slug:slugB});
writeFileSync(credentialsPath,JSON.stringify(creds),{mode:0o600});
pass('account A creates PHP hosting and account B creates isolated static hosting');
for(const suffix of ['','/files','/logs','/database']){
 assert.equal((await req('/projects/'+pb.id+suffix,{cookie:A})).status,404,'cross-user '+suffix);
}
for(const suffix of ['/restart','/stop','/start','/database','/packages','/sftp']){
 assert.equal((await req('/projects/'+pb.id+suffix,{cookie:A,method:'POST',body:{}})).status,404,'cross-user '+suffix);
}
assert.equal((await req('/projects/'+pb.id,{cookie:A,method:'DELETE'})).status,404);
pass('cross-user files, logs, database, lifecycle, package, SFTP and deletion access is rejected');
for(const slug of ['../abc','INVALID','admin','bad;id']){
 assert.equal((await req('/projects',{cookie:A,method:'POST',body:{name:'bad',slug,runtime:'php'}})).status,400);
}
assert.equal((await req('/projects',{cookie:B,method:'POST',body:{name:'duplicate',slug:slugA,runtime:'php'}})).status,409);
pass('invalid and duplicate project subdomains are rejected');
for(const filename of ['../','../../','/etc/passwd','sub/../../etc/passwd']){
 assert.equal((await req(`/projects/${pa.id}/files?read=1&path=${encodeURIComponent(filename)}`,{cookie:A})).status,400);
 assert.equal((await req(`/projects/${pa.id}/files`,{cookie:A,method:'POST',body:{op:'write',path:filename,content:'bad'}})).status,400);
}
pass('absolute paths and traversal are rejected for file reads and writes');
const file=async(op,filename,extra={})=>{
 const response=await req(`/projects/${pa.id}/files`,{cookie:A,method:'POST',body:{op,path:filename,...extra}});
 assert.equal(response.status,200,JSON.stringify(response.body));
 return response.body;
};
await file('write','test.txt',{content:'file-manager-ok'});
assert.equal((await req(`/projects/${pa.id}/files?read=1&path=test.txt`,{cookie:A})).body.content,'file-manager-ok');
await file('rename','test.txt',{to:'renamed.txt'});
assert.equal((await req(`/projects/${pa.id}/files?path=renamed.txt`,{cookie:A,method:'DELETE'})).status,200);
await file('write','upload.bin',{base64:Buffer.from([0,1,255,10]).toString('base64')});
assert.equal((await req(`/projects/${pa.id}/files?read=1&format=base64&path=upload.bin`,{cookie:A})).body.base64,'AAH/Cg==');
assert.equal((await req(`/projects/${pa.id}/files?path=upload.bin`,{cookie:A,method:'DELETE'})).status,200);
pass('file write, read, rename, delete and binary transfer work');

const backendBefore=JSON.parse(docker(['inspect','zh-backend']))[0];
assert.equal(backendBefore.HostConfig.Memory,384*1024*1024,'The large-transfer test must retain the backend memory limit');
const largeBinary=Buffer.alloc(20*1024*1024,0xa5);
const largePayload=JSON.stringify({op:'write',path:'large-transfer.bin',base64:largeBinary.toString('base64')});
let heldRequest;
const heldResponse=new Promise((resolve,reject)=>{
 heldRequest=https.request(origin+`/api/projects/${pa.id}/files`,{
  method:'POST',rejectUnauthorized:false,
  headers:{Origin:origin,Cookie:A,'Content-Type':'application/json','Content-Length':Buffer.byteLength(largePayload)},
  timeout:30000,
 },response=>{
  let raw='';
  response.on('data',chunk=>{raw+=chunk});
  response.on('end',()=>resolve({status:response.statusCode,body:raw}));
 });
 heldRequest.on('error',reject);
 heldRequest.on('timeout',()=>heldRequest.destroy(new Error('Large-transfer admission test timed out')));
});
// Observe a rejection while the first request is still reading its body. This
// exercises admission before JSON parsing through the real TLS reverse proxy.
heldResponse.catch(()=>{});
let probeCreated=false;
try{
 heldRequest.write(largePayload.slice(0,256));
 let admission;
 for(let attempt=0;attempt<15;attempt++){
  admission=await req(`/projects/${pa.id}/files`,{cookie:A,method:'POST',body:{op:'write',path:'admission-probe.txt',content:'probe'}});
  if(admission.status===503)break;
  assert.equal(admission.status,200,JSON.stringify(admission.body));
  probeCreated=true;
  await new Promise(resolve=>setTimeout(resolve,100));
 }
 assert.equal(admission.status,503,'A concurrent upload must be rejected before parsing its body');
 assert.equal(admission.body.error,'UPLOAD_BUSY');
 assert.equal(admission.headers['retry-after'],'2');
 heldRequest.end(largePayload.slice(256));
 const uploaded=await heldResponse;
 assert.equal(uploaded.status,200,uploaded.body);
}finally{
 heldRequest.destroy();
}
const downloaded=await req(`/projects/${pa.id}/files?read=1&format=base64&path=large-transfer.bin`,{cookie:A});
assert.equal(downloaded.status,200);
const restoredBinary=Buffer.from(downloaded.body.base64,'base64');
assert.equal(restoredBinary.length,largeBinary.length);
assert.equal(createHash('sha256').update(restoredBinary).digest('hex'),createHash('sha256').update(largeBinary).digest('hex'));
assert.equal((await req(`/projects/${pa.id}/files?path=large-transfer.bin`,{cookie:A,method:'DELETE'})).status,200);
if(probeCreated)assert.equal((await req(`/projects/${pa.id}/files?path=admission-probe.txt`,{cookie:A,method:'DELETE'})).status,200);
assert.equal((await req('/me/accept-terms',{cookie:A,method:'POST',body:{padding:'x'.repeat(65*1024)}})).status,413);
const backendAfter=JSON.parse(docker(['inspect','zh-backend']))[0];
assert.equal(backendAfter.RestartCount,backendBefore.RestartCount,'Maximum file transfers must not restart the backend');
assert.equal(backendAfter.State.OOMKilled,false,'Maximum file transfers must fit the backend memory budget');
const peak=Number(docker(['exec','zh-backend','cat','/sys/fs/cgroup/memory.peak']).trim());
assert.ok(Number.isFinite(peak)&&peak>0&&peak<=backendAfter.HostConfig.Memory,'Record the actual cgroups v2 memory peak');
pass(`20 MiB upload/download preserves content, concurrent upload returns 503, ordinary bodies retain their limit, backend peak ${Math.ceil(peak/1024/1024)} MiB`);

const container='zh-p-'+pa.id;
const inspect=()=>JSON.parse(docker(['inspect',container]))[0];
const ci=inspect();
assert.equal(ci.Config.User,'1000:1000');
assert.equal(ci.HostConfig.Privileged,false);
assert.equal(ci.HostConfig.ReadonlyRootfs,true);
assert.equal(ci.HostConfig.Memory,limits.memory*1048576);
assert.equal(ci.HostConfig.MemorySwap,limits.memory*1048576);
assert.equal(ci.HostConfig.NanoCpus,Math.floor(limits.cpu*1e9));
assert.equal(ci.HostConfig.PidsLimit,limits.pids);
assert.ok(ci.HostConfig.CapDrop.includes('ALL'));
assert.equal(ci.HostConfig.CapAdd,null,'Project runtimes must not add Linux capabilities');
assert.ok(ci.Mounts.every(mount=>!mount.Source.includes('docker.sock')));
pass('container UID, read-only root, capabilities and configured RAM, CPU and PID limits are enforced');
const targetIP=(name,networkName)=>{
 const target=JSON.parse(docker(['inspect',name]))[0];
 const address=target.NetworkSettings.Networks[networkName]?.IPAddress;
 assert.match(address,/^\d{1,3}(?:\.\d{1,3}){3}$/,'An assigned IPv4 address is required for isolation checks');
 return address;
};
const peerIP=targetIP('zh-p-'+pb.id,'zh-net-'+pb.id);
assert.equal((await web(slugB+'.'+limits.baseDomain)).status,200,'The target project must be serving before its network is tested');
docker(['exec','zh-p-'+pb.id,'wget','-qO-','-T','2','http://127.0.0.1:8080/']);
for(const [target,address,port] of [
 ['another project',peerIP,8080],
 ['platform API',targetIP('zh-backend','zawertun-net'),3000],
 ['platform PostgreSQL',targetIP('zh-postgres','zawertun-net'),5432],
]){
 const result=docker(['exec',container,'php','-r',`$s=@fsockopen('${address}',${port},$e,$m,2);echo $s?'REACHABLE':'BLOCKED';`]);
 assert.equal(result,'BLOCKED','A project must not directly connect to '+target);
}
const ownIP=targetIP(container,'zh-net-'+pa.id);
assert.equal(docker(['exec',container,'php','-r',"$s=@fsockopen('127.0.0.1',8080,$e,$m,2);echo $s?'READY':'FAILED';"]),'READY');
const reverse=spawnSync('docker',['exec','zh-p-'+pb.id,'wget','-qO-','-T','2','http://'+ownIP+':8080/'],{encoding:'utf8',timeout:10000});
assert.notEqual(reverse.status,0,'The second project must not directly connect to the first project');
pass('both project networks reject direct cross-user connections and the platform API and PostgreSQL stay unreachable');
docker(['exec',container,'ln','-sf','/etc/passwd','/var/www/html/escape-link']);
assert.equal((await req(`/projects/${pa.id}/files?read=1&path=escape-link`,{cookie:A})).status,400);
assert.equal((await req(`/projects/${pa.id}/files?path=escape-link`,{cookie:A,method:'DELETE'})).status,200);
pass('file manager rejects a symlink outside the project');
let demo;
for(let attempt=0;attempt<30;attempt++){
 demo=await web(slugA+'.'+limits.baseDomain);
 if(demo.status===200)break;
 await new Promise(resolve=>setTimeout(resolve,500));
}
assert.equal(demo.status,200);
assert.equal(demo.body,'Zawertun Host works!');
pass('Host-header routing executes the PHP project');
for(const action of ['stop','start','restart']){
 assert.equal((await req(`/projects/${pa.id}/${action}`,{cookie:A,method:'POST'})).status,200);
 assert.equal(inspect().State.Running,action!=='stop');
}
assert.equal((await req(`/projects/${pa.id}/logs`,{cookie:A})).status,200);
pass('project stop, start, restart and log access work');

assert.equal((await req(`/projects/${pa.id}/database`,{cookie:A,method:'POST'})).status,201);
assert.equal((await req(`/projects/${pb.id}/database`,{cookie:B,method:'POST'})).status,201);
const dbA=(await req(`/projects/${pa.id}/database`,{cookie:A})).body[0];
const dbB=(await req(`/projects/${pb.id}/database`,{cookie:B})).body[0];
const sqltest=`import mysql from 'mysql2/promise';
const a=${JSON.stringify(dbA)},b=${JSON.stringify(dbB)};
const foreign=await mysql.createConnection({host:'mariadb',user:b.db_user,password:b.password,database:b.db_name});
await foreign.query('CREATE TABLE smoke(id INT)');
await foreign.end();
const connection=await mysql.createConnection({host:'mariadb',user:a.db_user,password:a.password,database:a.db_name});
await connection.query('CREATE TABLE smoke(id INT)');
await connection.query('INSERT INTO smoke VALUES(1)');
let denied=0;
for(const query of ['SELECT * FROM '+b.db_name+'.smoke','SELECT * FROM mysql.user','CREATE DATABASE forbidden_${tag}']){
 try{await connection.query(query)}catch(error){
  if(!['ER_TABLEACCESS_DENIED_ERROR','ER_DBACCESS_DENIED_ERROR','ER_SPECIFIC_ACCESS_DENIED_ERROR'].includes(error.code))throw error;
  denied++;
 }
}
if(denied!==3)throw new Error('Database isolation failed');
const [rows]=await connection.query('SHOW DATABASES');
if(rows.some(row=>row.Database===b.db_name))throw new Error('Foreign database is visible');
await connection.query('DROP TABLE smoke');
await connection.end();
console.log('DB_PERMISSIONS_OK');`;
assert.match(docker(['exec','-i','zh-backend','node','--input-type=module','-'],sqltest),/DB_PERMISSIONS_OK/);
pass('MariaDB permits own DDL and DML while rejecting foreign databases, system tables and global database creation');
const pma=await web('db.'+limits.baseDomain);
assert.equal(pma.status,200);
assert.match(pma.body,/phpMyAdmin/);
pass('shared phpMyAdmin login page is available');

async function deniedWS(id,requestOrigin){
 return new Promise((resolve,reject)=>{
  const ws=new WebSocket(`wss://localhost:8443/api/projects/${id}/terminal`,{
   rejectUnauthorized:false,headers:{Cookie:A,Origin:requestOrigin},
  });
  const timeout=setTimeout(()=>{ws.terminate();reject(new Error('WebSocket authorization timed out'))},15000);
  ws.on('unexpected-response',(_request,response)=>{clearTimeout(timeout);resolve(response.statusCode);response.destroy()});
  ws.on('open',()=>{clearTimeout(timeout);ws.close();reject(new Error('Unauthorized terminal opened'))});
  ws.on('error',()=>{});
 });
}
assert.equal(await deniedWS(pb.id,origin),404);
assert.equal(await deniedWS(pa.id,'https://evil.example'),403);
pass('terminal ownership and request Origin are enforced');
await new Promise((resolve,reject)=>{
 const ws=new WebSocket(`wss://localhost:8443/api/projects/${pa.id}/terminal`,{
  rejectUnauthorized:false,headers:{Cookie:A,Origin:origin},
 });
 let raw='',sent=false;
 const timeout=setTimeout(()=>{ws.terminate();reject(new Error('Terminal output timed out'))},30000);
 ws.on('message',chunk=>{
  raw+=chunk.toString();
  if(!sent){
   sent=true;
   ws.send(JSON.stringify({input:'id -u; pwd; touch /var/www/html/.terminal-user-test && echo PROJECT_WRITE_OK; test ! -w /etc && echo ROOTFS_READ_ONLY; test ! -e /var/run/docker.sock && echo SOCKET_ABSENT; rm -f /var/www/html/.terminal-user-test; echo TERMINAL_DONE\n'}));
  }
  if(raw.includes('1000\r\n')&&raw.includes('/var/www/html\r\n')&&raw.includes('PROJECT_WRITE_OK')&&raw.includes('ROOTFS_READ_ONLY')&&raw.includes('SOCKET_ABSENT')){
   clearTimeout(timeout);
   ws.close();
   resolve();
  }
 });
 ws.on('error',error=>{clearTimeout(timeout);reject(error)});
});
pass('web terminal can write project files with a read-only container root and no Docker socket');

const keyPath=path.join(fixtureDir,'sftp-key');
assert.equal(spawnSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',keyPath]).status,0);
const sftp=await req(`/projects/${pa.id}/sftp`,{cookie:A,method:'POST',body:{publicKey:readFileSync(keyPath+'.pub','utf8').trim()}});
assert.equal(sftp.status,200,JSON.stringify(sftp.body));
docker(['exec','zh-sftp-'+pa.id,'/usr/sbin/sshd','-t','-f','/etc/ssh/sshd_config']);
const sftpArgs=['-q','-o','StrictHostKeyChecking=no','-o','UserKnownHostsFile=/dev/null','-o','BatchMode=yes','-i',keyPath,'-P',String(sftp.body.port),'-b','-','project@127.0.0.1'];
let sf;
for(let attempt=0;attempt<15;attempt++){
 sf=spawnSync('sftp',sftpArgs,{input:'pwd\nls /\nls /files/index.php\n',encoding:'utf8',timeout:15000});
 if(sf.status===0)break;
 await new Promise(resolve=>setTimeout(resolve,1000));
}
assert.equal(sf.status,0,sf.stderr);
assert.match(sf.stdout,/\/files/);
const escaped=spawnSync('sftp',sftpArgs,{input:'get /../../etc/passwd '+path.join(fixtureDir,'forbidden-passwd')+'\n',encoding:'utf8',timeout:15000});
assert.notEqual(escaped.status,0);
pass('SFTP authenticates with the project key and rejects a chroot escape');
const quota=docker(['exec',container,'sh','-c',`fallocate -l ${pa.storage_mb+10}M /var/www/html/.quota-test 2>/tmp/quota-error; cat /tmp/quota-error; rm -f /var/www/html/.quota-test`]);
assert.match(quota,/No space left on device/);
pass('kernel-enforced project disk allocation rejects writes beyond its filesystem');
const network=JSON.parse(docker(['network','inspect','zh-net-'+pa.id]))[0];
assert.equal(network.Internal,true);
const gateway=network.IPAM.Config[0].Gateway;
const reach=docker(['exec',container,'php','-r',`$s=@fsockopen('${gateway}',22,$e,$m,2);echo $s?'HOST_REACHABLE':'HOST_BLOCKED';`]);
assert.equal(reach,'HOST_BLOCKED');
pass('the project cannot connect to host SSH through its bridge gateway');

assert.equal((await req('/me',{cookie:B,method:'DELETE',body:{password:creds.b.password,confirmation:'wrong-name'}})).status,400);
assert.equal((await req('/projects/'+pb.id,{cookie:B})).status,200);
pass('account removal requires the exact username confirmation');
assert.equal((await req('/me',{cookie:B,method:'DELETE',body:{password:'incorrect-password-long',confirmation:creds.b.username}})).status,401);
assert.equal((await req('/projects/'+pb.id,{cookie:B})).status,200);
pass('account removal requires the current local password');
assert.equal((await req('/me',{cookie:B,method:'DELETE',body:{password:creds.b.password,confirmation:creds.b.username}})).status,200);
assert.equal((await req('/me',{cookie:B})).status,401);
assert.equal((await req('/auth/login',{method:'POST',body:{identifier:creds.b.username,password:creds.b.password}})).status,401);
assert.equal((await req('/projects/'+pb.id,{cookie:A})).status,404);
pass('account removal revokes sessions and cleans owned projects and databases');
writeFileSync(reportPath,'# Isolated integration results\n\n'+new Date().toISOString()+'\n\n'+results.map(name=>'- PASS '+name).join('\n')+'\n',{mode:0o600});
console.log(`All ${results.length} integration checks passed. Report ${reportPath}`);
console.log(`Fixture credentials ${credentialsPath}. Account A and project ${slugA} remain for inspection.`);
