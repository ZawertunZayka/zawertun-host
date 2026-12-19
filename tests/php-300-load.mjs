// Destructive load test: run ONLY on a disposable, isolated ZSTI Host VM.
// ZAWERTUN_LOAD_PROFILE=mixed ZAWERTUN_LOAD_ACTIVE_PHP=30 selects 200 static
// plus 100 PHP, manually stopping 70 PHP fixtures during provisioning.
// Shared pools require explicit opt-in and retain their private archives on the throwaway VM.
import {runningInventory,containerWindow,schoolVmBudget,accountInventory,cleanupFixture,seedUsers,resourceWindow,probe,wave,workload,soak,soakOptions} from './site-load-wave.mjs';
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {cpus,totalmem,release} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import {lstatSync,mkdirSync,mkdtempSync,writeFileSync,readFileSync,unlinkSync} from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import {performance} from 'node:perf_hooks';

assert.equal(process.env.ZAWERTUN_DISPOSABLE_STACK,'true','Set ZAWERTUN_DISPOSABLE_STACK=true on the disposable VM');
assert.equal(process.getuid?.(),0,'Run as root on the disposable VM');
const marker=lstatSync('/etc/zsti-disposable-test');
assert.ok(marker.isFile()&&marker.uid===0,'The disposable VM marker must be a root-owned regular file');
const origin='https://localhost:8443';
const {projects,...plan}=workload(process.env.ZAWERTUN_LOAD_PROFILE,process.env.ZAWERTUN_LOAD_ACTIVE_PHP);
const longRun=soakOptions(process.env.ZAWERTUN_SOAK_MINUTES,process.env.ZAWERTUN_SOAK_CLIENTS,process.env.ZAWERTUN_SOAK_MAX_RPS);
const storageMode=process.env.ZAWERTUN_LOAD_STORAGE??'project';
assert.ok(storageMode==='project'||(storageMode==='account'&&plan.profile==='mixed'),'Shared storage requires the mixed profile');
plan.storageMode=storageMode;
const count=projects.length;
const tag=randomBytes(6).toString('hex');
const accounts=Array.from({length:count},(_,i)=>({...projects[i],id:randomUUID(),token:randomBytes(32).toString('hex'),username:`load_${tag}_${i}`,email:`load_${tag}_${i}@example.test`,slug:`load-${tag}-${i}`}));
const created=[];
const results={plan,soakOptions:longRun,target:count,waves:[],created:0,createFailures:[],http:{},samples:[],cleanupFailures:[],passed:false,limitations:['Synthetic database sessions bypass registration and Microsoft login','One project per owner. Inactive PHP projects are manually stopped. No automatic wake test','Traffic is local and does not include Cloudflare or external network','The platform limits remain enabled; refusing creation is a test failure']};
if(storageMode==='account')results.limitations.push('Private account archives remain on the disposable VM. Discard the VM after collecting evidence.');
results.fixtureUsers=accounts.map(({id,username,slug,runtime,active})=>({id,username,slug,runtime,active}));
mkdirSync('/var/lib/zawertun-test-evidence',{recursive:true,mode:0o700});
const evidence=mkdtempSync('/var/lib/zawertun-test-evidence/php-300-');
function machine(){
 const cpu=cpus();
 const fs=spawnSync('findmnt',['-no','FSTYPE','--target','/opt/zawertun-host/data'],{encoding:'utf8',timeout:5000});
 const scripts=['php-300-load.mjs','site-load-wave.mjs'];
 const rev=spawnSync('git',['-C',fileURLToPath(new URL('../',import.meta.url)),'rev-parse','--verify','HEAD'],
  {encoding:'utf8',timeout:5000});
 const commit=rev.status===0&&/^[a-f0-9]{40}$/.test(rev.stdout.trim())?rev.stdout.trim():null;
 return {runnerCommit:commit,cpus:cpu.length,model:cpu[0]?.model,memoryBytes:totalmem(),kernel:release(),node:process.version,
  filesystem:fs.status===0?fs.stdout.trim():null,
  scriptSha256:Object.fromEntries(scripts.map(name=>[name,createHash('sha256')
   .update(readFileSync(new URL(name,import.meta.url))).digest('hex')]))};
}
results.machine=machine();
function resources(){
 const read=name=>readFileSync('/proc/'+name,'utf8');
 const oomKills=Number(read('vmstat').match(/^oom_kill (\d+)$/m)?.[1]);
 assert.ok(Number.isSafeInteger(oomKills),'Missing VM OOM counter');
 return {at:new Date().toISOString(),oomKills,cpu:read('stat').split('\n')[0],
  availableKiB:Number(read('meminfo').match(/^MemAvailable:\s+(\d+)/m)?.[1]),
  pressure:['cpu','memory','io'].map(name=>[name,read('pressure/'+name).trim()]),
  disk:read('diskstats').trim().split('\n').filter(row=>!/^\s*\d+\s+\d+\s+(loop|ram)\d+\s/.test(row)),
 };
}
results.baseline=resources();
results.soakSamples=[];
const report=()=>writeFileSync(`${evidence}/results.json`,JSON.stringify(results,null,2)+'\n',{mode:0o600});
report();
function docker(args,input){
 const r=spawnSync('docker',args,{input,encoding:'utf8',timeout:180000,maxBuffer:2*1024*1024});
 if(r.status!==0)throw new Error(`Docker operation failed (${r.status??r.error?.message??'unknown'})`);
 return r.stdout;
}
function containers(initial){
 // Reinspect exited containers too. A missing original ID means a removal
 // or replacement even when a new container has exactly the same name.
 const ids=docker(['ps','--quiet','--no-trunc',...(initial?['--all']:[])]).trim().split('\n')
  .filter(id=>!initial||initial.has(id));
 if(initial&&!ids.length)return new Map();
 assert.ok(ids.length<=1024&&ids.every(id=>/^[a-f0-9]{64}$/.test(id)),'Unexpected running inventory');
 return runningInventory(docker(['inspect','--type=container','--format',
  '{{.Id}} {{.State.Running}} {{.RestartCount}} {{.State.StartedAt}} {{.State.OOMKilled}}',...ids]));
}
function inside(source,payload){return docker(['exec','-i','zh-backend','node','--import','tsx','--input-type=module','-e',source],JSON.stringify(payload));}
function accountSnapshot(rows){
 const source=`import {storage} from './src/storage.ts';
  console.log(JSON.stringify(await storage({op:'quota-status'})));`;
 return accountInventory(JSON.parse(inside(source,{})),rows);
}
function api(path,{method='GET',body,cookie}={}){return new Promise((resolve,reject)=>{
 const data=body===undefined?undefined:JSON.stringify(body);
 const req=https.request(origin+'/api'+path,{method,rejectUnauthorized:false,timeout:120000,headers:{Origin:origin,...(cookie?{Cookie:`__Host-zh=${cookie}`}:{ }),...(data?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}:{})}},res=>{
  const chunks=[];let size=0;res.on('data',chunk=>{size+=chunk.length;if(size<=65536)chunks.push(chunk);});
  res.on('error',reject);res.on('end',()=>{let body;try{body=JSON.parse(Buffer.concat(chunks).toString())}catch{body={}}resolve({status:res.statusCode,body});});
 });req.on('error',reject);req.on('timeout',()=>req.destroy(new Error('API request timeout')));req.end(data);
});}
function site(account){return new Promise(resolve=>{
 const host=account.slug+'.zawertun.com',expected=probe(account).body;
 const start=performance.now();
 const deadline=AbortSignal.timeout(30000);
 const req=http.get('http://127.0.0.1/',{headers:{Host:host},signal:deadline},res=>{
  const chunks=[];let size=0;res.on('data',chunk=>{size+=chunk.length;if(size<=16384)chunks.push(chunk)});
  res.on('end',()=>resolve({status:res.statusCode,valid:size===Buffer.byteLength(expected)&&Buffer.concat(chunks).toString()===expected,ms:performance.now()-start}));
  res.on('error',()=>resolve({status:'response-error',valid:false,ms:performance.now()-start}));
 });req.on('error',()=>resolve({status:deadline.aborted?'timeout':'request-error',valid:false,ms:performance.now()-start}));
});}
function sample(label){
 const r=spawnSync('docker',['stats','--no-stream','--format','{{.Name}} {{.CPUPerc}} {{.MemUsage}}'],{encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
 results.samples.push({label,at:new Date().toISOString(),dockerStats:r.status===0?r.stdout.trim().split('\n'):[],error:r.status===0?null:'docker stats failed',meminfo:readFileSync('/proc/meminfo','utf8').split('\n').filter(x=>/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/.test(x))});
}
function sampleConcurrent(){return new Promise(resolve=>{
 const child=spawn('docker',['stats','--no-stream','--format','{{.Name}} {{.CPUPerc}} {{.MemUsage}}']);
 let output='',settled=false;
 const timer=setTimeout(()=>child.kill('SIGKILL'),30000);
 const done=(code)=>{if(settled)return;settled=true;clearTimeout(timer);results.samples.push({label:'during-concurrent-http',at:new Date().toISOString(),dockerStats:code===0?output.trim().split('\n'):[],error:code===0?null:'docker stats failed',meminfo:readFileSync('/proc/meminfo','utf8').split('\n').filter(x=>/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/.test(x))});resolve();};
 child.stdout.on('data',chunk=>{if(output.length<1024*1024)output+=chunk;});
 child.on('error',()=>done(null));child.on('close',done);
});}
let seeded=false,interrupted=false;
process.on('SIGINT',()=>{interrupted=true;});
process.on('SIGTERM',()=>{interrupted=true;});
try{
 const backendImage=docker(['inspect','--type=container','--format','{{.Image}}','zh-backend']).trim();
 assert.match(backendImage,/^sha256:[0-9a-f]{64}$/);
 results.backendImage=backendImage;
 const options=await api('/auth/options');
 assert.equal(options.status,200);assert.equal(options.body.mode,'legacy','Use legacy authentication on the isolated stack for synthetic sessions');assert.equal(options.body.registrationOpen,false,'Keep public registration closed');
 const health=await api('/health');assert.equal(health.status,200,'Stack must be healthy before test');
 if(storageMode==='account'){
  results.storageBefore=accountSnapshot([]);
  assert.equal(results.storageBefore.archiveBytes,0,'Use a fresh disposable VM without archives');
  results.diskBudget=schoolVmBudget(results.machine,results.storageBefore,count);
  report();
 }
 const seed=`
  import {sql} from './src/db.ts';
  import {config} from './src/config.ts';
  import {CURRENT_TERMS_VERSION} from './src/terms.ts';
  import {createHash} from 'node:crypto';
  let input='';for await(const c of process.stdin)input+=c;
  const rows=JSON.parse(input);
  if(config.STORAGE_MODE!==${JSON.stringify(storageMode)}||config.BASE_DOMAIN!=='zawertun.com')throw Error('Unexpected storage mode or test domain');
  if(config.STORAGE_MODE==='account'&&(config.USER_STORAGE_MB!==512||config.MAX_PROJECTS!==2))throw Error('Expected school account limits');
  if(config.AUTH_MODE!=='legacy'||config.REGISTRATION_OPEN==='true')throw Error('Legacy closed fixture required');
  const accepted=await sql.begin(tx=>(${seedUsers.toString()})(tx,config,rows,CURRENT_TERMS_VERSION,createHash));
  await sql.end();
  console.log(accepted?'accepted':'capacity-refused');
 `;
 // A process failure can happen after commit. Only an explicit refusal
 // before inserting anything permits us to skip the existing cleanup barrier.
 seeded=true;
 const outcome=inside(seed,accounts).trim();
 if(outcome==='capacity-refused'){
  seeded=false;
  throw Error('Insufficient account or per-user project capacity for these fixtures');
 }
 assert.equal(outcome,'accepted','Uncertain fixture seed result');
 sample('before');
 const provisionBefore=resources();
 const provisionStart=performance.now();
 for(const a of accounts){
  if(interrupted)throw new Error('Interrupted; starting fixture cleanup');
  let response;try{response=await api('/projects',{method:'POST',cookie:a.token,body:{name:'Synthetic load fixture',slug:a.slug,runtime:a.runtime,execution_mode:a.execution_mode}});}catch(e){results.createFailures.push({index:created.length,error:String(e.message)});break;}
  if(response.status!==201||!response.body?.id){results.createFailures.push({index:created.length,status:response.status,error:String(response.body?.error??'unexpected response').slice(0,200)});break;}
  created.push({id:response.body.id,account:a});results.created=created.length;
  if(storageMode==='account')assert.equal(response.body.storage_mb,512,'Wrong project reservation size');
  const projectPath='/projects/'+response.body.id;
  const write=await api(projectPath+'/files',{method:'POST',cookie:a.token,body:{op:'write',...probe(a).file}});
  assert.equal(write.status,200,'Failed to write the per-site marker');
  if(!a.active){
   const stop=await api(projectPath+'/stop',{method:'POST',cookie:a.token});
   assert.equal(stop.status,200,'Inactive PHP fixture could not be stopped');
  }
  if(created.length%25===0){console.log(`Created ${created.length}/${count} projects`);report();}
 }
 results.provisionMs=Math.round(performance.now()-provisionStart);
 results.provisionResources=resourceWindow(provisionBefore,resources());
 sample('after-provision');
 if(created.length!==count)throw new Error(`Only ${created.length} of ${count} projects could be created; see createFailures`);
 if(storageMode==='account'){
  results.storageLoaded=accountSnapshot(created);
  report();
 }
 const active=accounts.filter(a=>a.active);
 // Interleave PHP with static targets, even in the smaller waves.
 const targets=active.map((a,i)=>({a,key:(a.runtime==='static'?i/plan.staticCount:(i-plan.staticCount)/plan.activePhp)}))
  .sort((a,b)=>a.key-b.key).map(({a})=>a);
 const initial=containers();
 for(const clients of plan.clients){
  if(interrupted)throw new Error('Interrupted; starting fixture cleanup');
  const before=resources();
  assert.equal(before.oomKills,results.baseline.oomKills,'VM OOM before wave');
  const concurrentSample=sampleConcurrent();
  const metrics=await wave(targets,clients,site);
  metrics.resources=resourceWindow(before,resources());
  await concurrentSample;
  results.waves.push(metrics);
  metrics.containers=containerWindow(initial,containers(initial));
  results.http=metrics; // Preserve historical PHP-only report shape.
  report();
  assert.ok(metrics.containers.stable,'Container stopped, replaced or restarted during waves');
  assert.equal(metrics.resources.after.oomKills,results.baseline.oomKills,'VM OOM before or during wave');
 }
 if(longRun.durationMs){
  assert.ok(results.waves.every(w=>w.successful===w.total),'Resolve wave failures before soak');
  const before=resources();
  results.soak=await soak(targets,longRun,site,{
   stop:()=>interrupted,
   checkpoint:progress=>{
    const current=resources();
    results.soakSamples.push({...progress,...current});
    report();
    assert.equal(current.oomKills,results.baseline.oomKills,'VM OOM during soak');
   },
  });
  results.soak.resources=resourceWindow(before,resources());
  results.soak.containers=containerWindow(initial,containers(initial));
  assert.ok(results.soak.containers.stable,'Container stopped, replaced or restarted during soak');
  assert.ok(!results.soak.interrupted&&results.soak.total>=targets.length&&results.soak.totalMs>=longRun.durationMs);
  assert.equal(results.soak.successful,results.soak.total,'Soak HTTP or site isolation failure');
 }
 sample('after-concurrent-http');
 results.final=resources();
 assert.equal(results.final.oomKills,results.baseline.oomKills,'VM OOM during load');
 assert.ok(!interrupted,'Interrupted during final wave');
 assert.ok(results.waves.every(w=>w.successful===w.total),'HTTP status or project marker mismatch');
 assert.ok(results.samples.every(s=>!s.error),'Missing Docker statistics');
 results.passed=true;
}catch(e){results.error=String(e.message);console.error(`FAIL: ${results.error}`);}
finally{
 // A validation failure runs inside the same exclusive queue as creation.
 // It establishes that any request whose response timed out has settled.
 let cleanupSafe=seeded;
 if(seeded){try{
  const barrier=await api('/projects',{method:'POST',cookie:accounts[0].token,body:{}});
  if(barrier.status!==400)throw Error(`barrier HTTP ${barrier.status}`);
 }catch(e){cleanupSafe=false;results.cleanupFailures.push({error:`Provisioning barrier failed: ${e.message}; fixtures retained for manual cleanup`});}}
 // Discover committed creates even when the response was lost to a timeout.
 if(cleanupSafe){try{
  const inventory=`import {sql} from './src/db.ts';let input='';for await(const c of process.stdin)input+=c;const rows=JSON.parse(input);const projects=[];for(const r of rows){const found=await sql\`select id,slug,user_id from projects where user_id=\${r.id}\`;for(const p of found)projects.push(p);}console.log(JSON.stringify(projects));await sql.end();`;
  const found=JSON.parse(inside(inventory,accounts.map(({id})=>({id}))));
  const known=new Set(created.map(p=>p.id));
  for(const p of found){const account=accounts.find(a=>a.id===p.user_id);if(!account||p.slug!==account.slug)throw Error('Unexpected project for fixture account');if(!known.has(p.id)){created.push({id:p.id,account});known.add(p.id);}}
 }catch(e){cleanupSafe=false;results.cleanupFailures.push({error:`Fixture inventory failed: ${e.message}`});}}
 // Deletion is restricted to fixture-owned IDs and the owner's session.
 for(const project of cleanupSafe?created:[]){try{const result=await api(`/projects/${project.id}`,{method:'DELETE',cookie:project.account.token});if(result.status!==200)throw Error(`HTTP ${result.status}`);
  if(storageMode==='account')continue;
  const marker=`/opt/zawertun-host/data/archived/${project.id}.retired`;const image=`/opt/zawertun-host/data/archived/${project.id}.img`;
  const metadata=JSON.parse(readFileSync(marker,'utf8'));if(metadata.owner!==project.account.id)throw Error('Archive owner mismatch');unlinkSync(image);unlinkSync(marker);
 }catch(e){results.cleanupFailures.push({id:project.id,error:String(e.message)});}}
 if(cleanupSafe){try{
  const cleanup=`import {sql} from './src/db.ts';
   import {config} from './src/config.ts';
   import {storage} from './src/storage.ts';
   if(config.STORAGE_MODE!==${JSON.stringify(storageMode)}||config.AUTH_MODE!=='legacy'||config.REGISTRATION_OPEN!=='false')throw Error('Fixture configuration changed');
   let input='';for await(const c of process.stdin)input+=c;
   for(const r of JSON.parse(input))await sql.begin(tx=>(${cleanupFixture.toString()})(tx,r,config.STORAGE_MODE,storage));
   await sql.end();`;
  // Bound each docker exec independently of the total number of unmounts.
  for(let i=0;i<accounts.length;i+=10){
   inside(cleanup,accounts.slice(i,i+10).map(({id,username,email})=>({id,username,email})));
  }
  if(storageMode==='account')results.storageAfter=accountSnapshot([]);
 }catch(e){results.cleanupFailures.push({error:`Fixture account cleanup: ${e.message}`});}}
 if(results.cleanupFailures.length)results.passed=false;
 report();console.log(`Evidence: ${evidence}/results.json`);
 if(results.cleanupFailures.length)console.error('Cleanup incomplete: inspect the listed fixture IDs on the disposable VM.');
 process.exitCode=results.passed?0:1;
}
