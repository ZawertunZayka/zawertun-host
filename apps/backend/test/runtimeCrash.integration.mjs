// Only the disposable lab driver starts and kills the Rust child. This
// client receives no database credentials and never accesses Docker.
import assert from 'node:assert/strict';
import {readFile,lstat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {request} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {runtimeActivityClient} from '../src/runtimeActivity.ts';

const env=process.env;
assert.ok(env.CI==='true'&&env.GITHUB_ACTIONS==='true'&&env.RUNNER_ENVIRONMENT==='github-hosted'
 &&env.ZAWERTUN_DISPOSABLE_DOCKER_TESTS==='1'&&!env.ZAWERTUN_AUDIT_DATABASE_URL);
const project=env.ZAWERTUN_TEST_PROJECT,owner=env.ZAWERTUN_TEST_OWNER;
const root=dirname(env.ZAWERTUN_TEST_PROJECTS_ROOT);
assert.match(root,/^\/tmp\/zh-php-adoption-[a-zA-Z0-9]{8}$/);
assert.equal((await readFile(root+'/.zawertun-disposable-lab','utf8')).trim(),project);
for(let attempt=0;;attempt++){
 const info=await lstat(root+'/http-admitted').catch(error=>{
  if(error.code!=='ENOENT')throw error;
 });
 if(info){
  assert.ok(info.isFile()&&info.size===0&&info.nlink===1&&info.uid===process.getuid()&&(info.mode&0o777)===0o600);
  break;
 }
 assert.ok(attempt<400,'manager never reached HTTP admission');
 await delay(100);
}
const socketPath=root+'/control.sock';
// Hold an admitted HTTP lease without completing it. The lost lease is
// deliberate. A restart cannot infer consumer quiescence from a dead peer.
await runtimeActivityClient(socketPath)({owner,project,kind:'http'});
// The running recovery case deliberately leaves the original enabled intent.
if(env.ZAWERTUN_TEST_CRASH_RUNNING!=='1'){
 const response=await new Promise((resolve,reject)=>{
  const req=request({socketPath,path:'/v1/projects/'+project+'/owners/'+owner+'/stop',
   method:'POST',agent:false,signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json'}
  },resolve);
  req.on('error',reject);
  req.end(JSON.stringify({actor:owner,epoch:project,revision:0}));
 });
 assert.equal(response.statusCode,200);
 let body='';
 for await(const chunk of response){
  body+=chunk;
  assert.ok(body.length<=4096);
 }
 assert.ok(response.complete);
 assert.deepEqual(JSON.parse(body),{epoch:project,revision:1,desired:'manual_stopped',application:'draining'});
}
