import https from 'node:https';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {spawnSync} from 'node:child_process';
const creds=JSON.parse(readFileSync(new URL('./.env',import.meta.url),'utf8'));
const req=(path,method='GET',body,cookie=creds.a.cookie)=>new Promise((resolve,reject)=>{const data=body?JSON.stringify(body):'';const r=https.request('https://localhost:8443/api'+path,{method,rejectUnauthorized:false,headers:{Origin:'https://localhost:8443',Cookie:cookie,'Content-Type':'application/json','Content-Length':Buffer.byteLength(data)}},res=>{let raw='';res.on('data',x=>raw+=x);res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(raw)})}catch{reject(Error('Invalid response '+res.statusCode))}})});r.on('error',reject);r.end(data);});
function sql(s){const r=spawnSync('docker',['exec','-i','zh-postgres','psql','-U','zawertun','-d','zawertun','-v','ON_ERROR_STOP=1','-q'],{input:s,encoding:'utf8'});assert.equal(r.status,0,'maintenance SQL failed');}
assert.equal((await req('/admin')).status,403);
sql(`UPDATE users SET role='admin' WHERE email='${creds.a.email}';`);
try{
 const info=await req('/admin');assert.equal(info.status,200);assert.ok(info.body.host.memory_used>0);assert.ok(info.body.host.disk_total>0);
 const b=info.body.users.find(u=>u.email===creds.b.email);assert.ok(b);
 assert.equal((await req('/admin/users/'+b.id,'PATCH',{disabled:true,max_projects:1})).status,200);
 assert.equal((await req('/auth/login','POST',{email:creds.b.email,password:creds.b.password},'')).status,401);
 assert.equal((await req('/admin/users/'+b.id,'PATCH',{disabled:false,max_projects:3})).status,200);
 const p=(await req('/projects')).body.find(p=>p.slug==='hello');
 assert.equal((await req(`/projects/${p.id}/packages`,'POST',{packages:['zip;id']})).status,400);
 console.log('PASS admin permission, user disable/login denial, quotas, metrics and package injection rejection');
 const built=await req(`/projects/${p.id}/packages`,'POST',{packages:['zip']});assert.equal(built.status,200,JSON.stringify(built.body));
 const out=spawnSync('docker',['exec','zh-p-'+p.id,'zip','-v'],{encoding:'utf8'});assert.equal(out.status,0);
 assert.equal((await req(`/projects/${p.id}/packages`,'POST',{packages:[]})).status,200);
 console.log('PASS actual whitelist package rebuild, zip execution and rollback');
}finally{sql(`UPDATE users SET role='user' WHERE email='${creds.a.email}'; UPDATE users SET disabled=false,max_projects=3 WHERE email='${creds.b.email}';`);}
