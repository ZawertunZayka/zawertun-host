import {RuntimeBroker} from '../../apps/runtime/server.mjs';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {request} from 'node:http';
import {createRequire} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {provisionTenant} from '../../apps/backend/src/mariaTenant.ts';
import {installWordPress} from '../../apps/backend/src/wordpress.ts';

const require=createRequire(new URL('../../apps/backend/package.json',import.meta.url));
const Docker=require('dockerode');
const mysql=require('mysql2/promise');
const [dbId,phpId,rootFile]=process.argv.slice(2);
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_ENVIRONMENT!=='github-hosted'||
 process.env.ZAWERTUN_DISPOSABLE_DOCKER_TESTS!=='1'||![dbId,phpId].every(id=>/^[a-f0-9]{64}$/.test(id)))process.exit(64);

const docker=new Docker({socketPath:'/var/run/docker.sock'});
const php=docker.getContainer(phpId);
const socketPath=rootFile+'.sock';
const broker=new RuntimeBroker().server();
const target=new Docker({socketPath}).getContainer(phpId);
const options={
 database:'p000000000001xschool',password:randomBytes(24).toString('hex'),
 login:'uczen',adminPassword:randomBytes(20).toString('hex'),
 title:'Szkoła ZSTI',hostname:'szkola.example.org',email:'uczen@example.org'
};
let stage='start isolated database';
function check(value){if(!value)throw new Error('check failed');}
async function address(container){
 const networks=Object.values((await container.inspect()).NetworkSettings.Networks);
 check(networks.length===1&&/^\d+\.\d+\.\d+\.\d+$/.test(networks[0].IPAddress));
 return networks[0].IPAddress;
}
async function ready(action){
 for(let attempt=0;;attempt++){
  try{return await action();}catch(error){
   if(attempt>=89)throw error;
   await delay(1000);
  }
 }
}
async function page(path,form,auth={}){
 const host=await address(php);
 const headers={host:options.hostname,...auth};
 if(form)headers['content-type']='application/x-www-form-urlencoded';
 return new Promise((resolve,reject)=>{
  const req=request({host,port:8080,path,method:form?'POST':'GET',headers,agent:false},response=>{
   let body='';
   response.setEncoding('utf8');
   response.on('data',chunk=>{body+=chunk;});
   response.on('error',reject);
   response.on('end',()=>resolve({body,status:response.statusCode,cookies:response.headers['set-cookie']??[]}));
  });
  req.on('error',reject);
  req.setTimeout(15000,()=>req.destroy(new Error('HTTP timeout')));
  req.end(form?new URLSearchParams(form).toString():undefined);
 });
}
async function home(){
 const {status,body}=await page('/');
 check(status===200&&body.includes(options.title)&&!body.includes(options.password)&&!body.includes(options.adminPassword));
}

async function test(){
 await new Promise((resolve,reject)=>broker.once('error',reject).listen(socketPath,resolve));
 const host=await address(docker.getContainer(dbId));
 const password=(await readFile(rootFile,'utf8')).trim();
 const connection=await ready(()=>mysql.createConnection({host,user:'root',password,connectTimeout:2000}));
 try{
  stage='provision restricted MariaDB tenant';
  await connection.query("CREATE USER 'zh_admin'@'%' ACCOUNT LOCK");
  await provisionTenant(connection,options.database,options.password,async()=>{
   stage='install from local image via Dockerode';
   await installWordPress(target,options);
  });
  stage='verify WordPress home and config protection';
  await home();
  check([403,404].includes((await page('/wp-config.php')).status));
  check([403,404].includes((await page('/wp-admin/install.php')).status));
  console.log('PASS offline installation and HTTP with PHP-FPM under 128 MiB / 0.25 CPU limits');

  stage='refuse reinstall on populated storage';
  let refused=false;
  try{await installWordPress(target,{...options,title:'Replacement',adminPassword:randomBytes(20).toString('hex')});}
  catch{refused=true;}
  check(refused);
  stage='restart PHP with original project files';
  await php.restart({t:5});
  await ready(home);
  stage='verify original administrator credentials';
  const login=await page('/wp-login.php',{log:options.login,pwd:options.adminPassword});
  check(login.status===302&&login.cookies.some(cookie=>cookie.startsWith('wordpress_logged_in_')));
  console.log('PASS reinstall blocked, original content and credentials survive PHP restart');
  stage='verify secure session and obtain WordPress REST nonce';
  const loggedIn=login.cookies.find(value=>value.startsWith('wordpress_logged_in_'));
  check(/; secure/i.test(loggedIn)&&/; httponly/i.test(loggedIn));
  const cookie=login.cookies.map(value=>value.split(';')[0]).join('; ');
  const nonce=await page('/wp-admin/admin-ajax.php?action=rest-nonce',undefined,{cookie});
  check(nonce.status===200&&/^[a-z0-9]{10}$/i.test(nonce.body));
  stage='save and read a private draft while the homepage is served';
  const rest='/?rest_route=/wp/v2/posts';
  const auth={cookie,'X-WP-Nonce':nonce.body};
  const title='Zadanie '+randomBytes(8).toString('hex');
  const [saved]=await Promise.all([page(rest,{title,status:'draft'},auth),home()]);
  check(saved.status===201);
  const post=JSON.parse(saved.body);
  check(post.status==='draft'&&post.title.rendered===title);
  const path=rest+'/'+post.id;
  const draft=await page(path,undefined,auth);
  check(draft.status===200&&JSON.parse(draft.body).title.rendered===title);
  const anonymous=await page(path);
  check([401,403,404].includes(anonymous.status)&&!anonymous.body.includes(title));
  console.log('PASS secure session, authenticated draft save during a homepage request and anonymous denial');
 }finally{await connection.end();}
}
// SQL, Docker, HTTP errors can include credentials, cookies or source. Only
// report the fixed stage, never the underlying exception or response.
test().catch(()=>{console.error('FAIL WordPress Docker integration at '+stage);process.exitCode=1;}).finally(()=>broker.close());
