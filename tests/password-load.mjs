import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,writeFileSync,readFileSync,chownSync,chmodSync} from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';

assert.equal(process.env.ZAWERTUN_DISPOSABLE_STACK,'true');
assert.ok(existsSync('/etc/zsti-disposable-test'));
assert.equal(process.getuid(),0);
const origin='https://localhost:8443';
const userId=randomUUID(),projectId=randomUUID();
const username='pwload_'+userId.slice(0,8);
const password='Synthetic legacy hosting password 42!';
mkdirSync('/var/lib/zawertun-test-evidence',{recursive:true,mode:0o700});
const evidence=mkdtempSync('/var/lib/zawertun-test-evidence/password-load-');
chmodSync(evidence,0o700);
const results={userId,projectId,passed:false};
const docker=(args,input)=>{
 const child=spawnSync('docker',args,{input,encoding:'utf8',timeout:180000,maxBuffer:2*1024*1024});
 if(child.status!==0)throw new Error('Disposable Docker operation failed: '+child.stderr.slice(0,200));
 return child.stdout;
};
const inside=(source,payload)=>docker(['exec','-i','zh-backend','node','--import','tsx','--input-type=module','-e',source],JSON.stringify(payload));
const req=(pathname,{method='GET',body,cookie=''}={})=>new Promise((resolve,reject)=>{
 const data=body===undefined?undefined:JSON.stringify(body);
 const request=https.request(origin+'/api'+pathname,{method,rejectUnauthorized:false,timeout:120000,headers:{
  Origin:origin,Cookie:cookie,...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{}),
 }},response=>{
  const chunks=[];
  response.on('data',chunk=>chunks.push(chunk));
  response.on('error',reject);
  response.on('end',()=>{
   try{resolve({status:response.statusCode,body:JSON.parse(Buffer.concat(chunks).toString()),cookie:response.headers['set-cookie']?.[0]?.split(';')[0]});}
   catch(error){reject(error);}
  });
 });
 request.on('error',reject);request.on('timeout',()=>request.destroy(new Error('Load request timeout')));request.end(data);
});
const broker=body=>new Promise((resolve,reject)=>{
 const data=JSON.stringify(body);
 const request=http.request({socketPath:'/run/zawertun-storage/storage.sock',method:'POST',path:'/',timeout:60000,headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}},response=>{
  let raw='';response.on('data',chunk=>raw+=chunk);response.on('end',()=>response.statusCode===200?resolve(JSON.parse(raw)):reject(new Error('Storage fixture failed')));
 });
 request.on('error',reject);request.on('timeout',()=>request.destroy(new Error('Storage fixture timeout')));request.end(data);
});
const healthProcess=()=>new Promise((resolve,reject)=>{
 const child=spawn('docker',['exec','zh-backend','node','-e',"fetch('http://127.0.0.1:3000/api/health',{signal:AbortSignal.timeout(8000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],{stdio:'ignore'});
 child.on('error',reject);child.on('close',code=>resolve(code));
});
let seeded=false,allocated=false;
let cgroup;
try{
 const options=await req('/auth/options');
 assert.equal(options.body.mode,'legacy');assert.equal(options.body.registrationOpen,false);
 const before=JSON.parse(docker(['inspect','zh-backend']))[0];
 const expectedMb=Number(process.env.EXPECTED_BACKEND_MEMORY_MB||384);
 assert.equal(before.HostConfig.Memory,expectedMb*1024*1024,'Use the declared server memory budget');
 assert.match(before.Id,/^[a-f0-9]{64}$/);
 cgroup='/sys/fs/cgroup/system.slice/docker-'+before.Id+'.scope';
 const events=()=>Object.fromEntries(readFileSync(cgroup+'/memory.events','utf8').trim().split('\n').map(line=>line.split(' ').map((value,index)=>index?Number(value):value)));
 results.limitMiB=expectedMb;results.oomKillsBefore=events().oom_kill;
 results.restartsBefore=before.RestartCount;results.pidBefore=before.State.Pid;
 // Hash in a separate, bounded fixture container, so fixture preparation itself
 // does not add a second native hash allocation to the running API process.
 const hash=docker(['run','--rm','--network','none','--memory','256m','--pids-limit','64','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges:true','--entrypoint','node',before.Config.Image,'--input-type=module','-e',
  `import argon2 from 'argon2';console.log(await argon2.hash(${JSON.stringify(password)},{type:argon2.argon2id,memoryCost:131072,timeCost:3,parallelism:4}));`,
 ]).trim();
 assert.match(hash,/m=131072,t=3,p=4/);
 inside(`import {sql} from './src/db.ts';import {CURRENT_TERMS_VERSION} from './src/terms.ts';
 const b=JSON.parse(await new Promise(r=>{let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>r(s));}));
 await sql.begin(async tx=>{await tx\`insert into users(id,username,email,password_hash,email_verified,max_projects,terms_version,terms_accepted_at)
 values(\${b.userId},\${b.username},\${b.username+'@example.test'},\${b.hash},true,0,\${CURRENT_TERMS_VERSION},now())\`;
 await tx\`insert into projects(id,user_id,name,slug,runtime,execution_mode,status,storage_mb)
 values(\${b.projectId},\${b.userId},'Password load fixture',\${b.username.replace('_','-')},'static','static','stopped',64)\`;});await sql.end();`,{userId,projectId,username,hash});
 seeded=true;
 await broker({op:'allocate',id:projectId,size:64});allocated=true;
 const data=randomBytes(20*1024*1024),digest=createHash('sha256').update(data).digest('hex');
 const filename='/opt/zawertun-host/data/projects/'+projectId+'/load.bin';
 writeFileSync(filename,data,{mode:0o644});chownSync(filename,1000,1000);
 const first=await req('/auth/login',{method:'POST',body:{identifier:username,password}});
 assert.equal(first.status,200,'Initial real 128 MiB password login');assert.ok(first.cookie);
 const logins=Array.from({length:6},()=>req('/auth/login',{method:'POST',body:{identifier:username,password}}));
 await delay(50);
 const download=req('/projects/'+projectId+'/files?read=1&format=base64&path=load.bin',{cookie:first.cookie});
 const health=healthProcess();
 const settled=await Promise.allSettled([...logins,download,health]);
 for(const result of settled)assert.equal(result.status,'fulfilled',String(result.reason));
 for(const result of settled.slice(0,6))assert.equal(result.value.status,200,'Concurrent legacy login');
 const file=settled[6].value;assert.equal(file.status,200);
 assert.equal(createHash('sha256').update(Buffer.from(file.body.base64,'base64')).digest('hex'),digest);
 assert.equal(settled[7].value,0,'The real healthcheck process must survive the concurrent workload');
 const after=JSON.parse(docker(['inspect','zh-backend']))[0];
 assert.equal(after.Id,before.Id);assert.equal(after.RestartCount,before.RestartCount);assert.equal(after.State.OOMKilled,false);
 results.oomKillsAfter=events().oom_kill;assert.equal(results.oomKillsAfter,results.oomKillsBefore,'No child process may be OOM-killed either');
 results.peakBytes=Number(readFileSync(cgroup+'/memory.peak','utf8').trim());
 assert.ok(results.peakBytes<=before.HostConfig.Memory);
 results.passed=true;
 console.log('PASS 128 MiB legacy logins, 20 MiB binary download and healthcheck share the declared backend memory budget');
}catch(error){results.error=String(error);throw error;}
finally{
 try{
  const after=JSON.parse(docker(['inspect','zh-backend']))[0];
  results.restartsAfter=after.RestartCount;results.pidAfter=after.State.Pid;results.containerOomKilled=after.State.OOMKilled;
  if(cgroup){
   results.peakBytes=Number(readFileSync(cgroup+'/memory.peak','utf8').trim());
   results.memoryEvents=Object.fromEntries(readFileSync(cgroup+'/memory.events','utf8').trim().split('\n').map(line=>line.split(' ').map((value,index)=>index?Number(value):value)));
  }
 }catch{results.metricsUnavailable=true;}
 writeFileSync(evidence+'/results.json',JSON.stringify(results,null,2),{mode:0o600});
 // Keep evidence if cleanup cannot execute after a failed container. Never touch
 // another account or an archived project on this disposable stack.
 try{
  if(allocated)await broker({op:'discard',id:projectId});
  if(seeded)inside(`import {sql} from './src/db.ts';const b=JSON.parse(await new Promise(r=>{let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>r(s));}));
  await sql.begin(async tx=>{const [u]=await tx\`select id from users where id=\${b.userId} and username=\${b.username} for update\`;if(!u)throw new Error('Fixture ownership changed');
  await tx\`delete from projects where id=\${b.projectId} and user_id=\${b.userId}\`;await tx\`delete from audit_logs where user_id=\${b.userId}\`;await tx\`delete from users where id=\${b.userId}\`;});await sql.end();`,{userId,projectId,username});
 }catch{console.error('Fixture cleanup needs review. Evidence is preserved at '+evidence);}
 console.log('Evidence '+evidence+'/results.json');
}
