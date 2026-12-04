// Functional UI regression with loopback API fixtures. Never targets production.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
const origin=process.env.ZSTI_BROWSER_ORIGIN??'http://127.0.0.1:4191';
assert.equal(new URL(origin).hostname,'127.0.0.1');assert.equal(new URL(origin).protocol,'http:');
let server,browser;let output='';
if(!process.env.ZSTI_BROWSER_ORIGIN){
 const vite=fileURLToPath(new URL('../../apps/frontend/node_modules/vite/bin/vite.js',import.meta.url));
 server=spawn(process.execPath,[vite,'--host','127.0.0.1','--port',new URL(origin).port,'--strictPort'],{cwd:fileURLToPath(new URL('../../apps/frontend/',import.meta.url)),stdio:['ignore','pipe','pipe']});
 server.stdout.on('data',chunk=>{output=(output+chunk).slice(-4096)});server.stderr.on('data',chunk=>{output=(output+chunk).slice(-4096)});
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error(output)),30000);server.once('error',reject);server.once('exit',code=>reject(new Error(`Vite exited ${code}: ${output}`)));server.stdout.on('data',chunk=>{if(chunk.toString().includes(origin)){clearTimeout(timer);resolve()}})});
}
const terms=(await readFile(new URL('../../apps/frontend/src/terms.ts',import.meta.url),'utf8')).match(/TERMS_VERSION='([^']+)'/)[1];
const calls=[],errors=[];let role='user',requests=[],notifications=[],projects=[],reviewFailure=false,dailyFailure=false;
const id='123e4567-e89b-42d3-a456-426614174000';
const date=new Date().toISOString();
const makeRequest=(changes={})=>({id,user_id:'fixture-user',project_name:'Szkolny projekt',type:'static',justification:'Projekt służy ćwiczeniom uczniów szkoły.',purpose:'Nauka tworzenia stron internetowych.',user_comment:null,admin_comment:null,status:'pending',reserved_storage_mb:0,expires_at:null,created_at:date,updated_at:date,project_id:null,history:[{id:'event-one',status:'pending',comment:null,actor:'user',created_at:date}],...changes});
let capacity={total:{used:299,limit:300,available:1},static:{used:200,limit:200,available:0},php:{used:99,limit:100,available:1}};
try{
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 await context.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname,body=request.postDataJSON();calls.push({path,search:url.search,method:request.method(),body});let result={},status=200;
  if(path==='/api/auth/options')result={mode:'microsoft',registrationOpen:false,schoolDomain:'zstigliwicepl.onmicrosoft.com'};
  else if(path==='/api/me')result={id:'fixture-user',username:'Uczen.test',role,max_projects:1,terms_version:terms,storage_quota_mb:500,project_storage_cap_mb:500};
  else if(path==='/api/theme')result={seasonalTheme:'default'};
  else if(path==='/api/capacity')result=capacity;
  else if(path==='/api/projects'&&request.method()==='POST'){
   assert.equal(body.capacity_request_id,id);assert.equal(body.runtime,'php');assert.equal(body.execution_mode,'docker');assert.equal(body.name,'Zarezerwowany PHP');
   projects=[{id,name:body.name,slug:body.slug,runtime:'php',execution_mode:'docker',status:'running',memory_mb:128,storage_mb:500,hostname:'fixture.zawertun.test',is_owner:true,packages:[],created_at:date}];result=projects[0];
  }else if(path==='/api/projects')result=projects;
  else if(path==='/api/projects/'+id)result=projects[0];
  else if(path==='/api/projects/'+id+'/database')result={count:0};
  else if(path==='/api/project-requests'&&request.method()==='POST'){
   if(dailyFailure){status=429;result={error:'PROJECT_REQUEST_DAILY_LIMIT'}}else{assert.ok(body.justification.length>=20);assert.ok(body.purpose.length>=10);requests=[makeRequest({...body})];result={request:requests[0]};status=201;}
  }else if(path==='/api/project-requests'||path==='/api/admin/project-requests'){
   let rows=requests;if(url.searchParams.get('status'))rows=rows.filter(item=>item.status===url.searchParams.get('status'));const total=rows.length;if(url.searchParams.get('before'))rows=rows.slice(25);const limit=Number(url.searchParams.get('limit')??25);result={requests:rows.slice(0,limit),total,next_cursor:rows.length>limit?'fixture-cursor':null,notifications:path==='/api/project-requests'?notifications:undefined};
  }else if(path==='/api/project-requests/notifications/read'){assert.deepEqual(body.ids,['notification-one']);notifications=[];result={ok:true};
  }else if(path==='/api/project-requests/'+id+'/cancel'){
   requests=requests.map(item=>({...item,status:'cancelled'}));result={request:requests[0]};
  }else if(path==='/api/admin/project-requests/'+id+'/review'){
   if(reviewFailure){status=409;result={error:'PROJECT_REQUEST_LIMIT_CHANGED'}}else{assert.equal(body.status,'approved');requests=requests.map(item=>({...item,status:'waiting',admin_comment:body.comment}));result={request:requests[0]};}
  }else{status=404;result={error:'Fixture route not found'}}
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(result)});
 });
 const page=await context.newPage();page.on('pageerror',error=>errors.push(String(error)));page.setDefaultTimeout(20000);
 await page.goto(origin+'/projects?create=1');
 let dialog=page.getByRole('dialog',{name:'Nowy projekt'});await dialog.waitFor();
 await dialog.getByText('0 wolnych z 200').waitFor();
 assert.ok(await dialog.getByRole('button',{name:'Utwórz projekt',exact:true}).isDisabled());
 await dialog.getByText('Osiągnięto limit projektów tego typu. Możesz złożyć wniosek o dodatkowe miejsce. Administrator rozpatrzy Twoją prośbę.').waitFor();
 await dialog.getByRole('button',{name:'Złóż wniosek',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'Wniosek o miejsce na projekt'});await dialog.waitFor();
 await dialog.getByLabel('Nazwa projektu',{exact:true}).fill('Szkolny projekt');await dialog.getByLabel('Uzasadnienie').fill('Potrzebuję miejsca na ćwiczenia szkolne.');await dialog.getByLabel('Przeznaczenie strony').fill('Ćwiczenia HTML i CSS w szkole.');
 await dialog.getByRole('button',{name:'Wyślij wniosek'}).click();await page.getByText('Wniosek zapisany. Sprawdź jego status poniżej.').waitFor();
 await page.locator('[data-request-id]').getByRole('button',{name:'Anuluj wniosek'}).click();
 await page.getByRole('dialog',{name:'Anulować wniosek?'}).getByRole('button',{name:'Anuluj wniosek',exact:true}).click();await page.getByText('Wniosek został anulowany.').waitFor();
 console.log('PASS capacity limit opens real request form and own cancellation API');
 requests=Array.from({length:26},(_,index)=>makeRequest({id:`123e4567-e89b-42d3-a456-${String(index+1).padStart(12,'0')}`,project_name:`Historia ${index+1}`,status:'cancelled'}));
 await page.getByRole('button',{name:'Odśwież',exact:true}).click();await page.getByText('1–25 z 26',{exact:true}).waitFor();await page.getByRole('button',{name:'Następna',exact:true}).click();await page.getByRole('heading',{name:'Historia 26',exact:true}).waitFor();assert.ok(calls.some(call=>call.search.includes('before=fixture-cursor')));await page.getByRole('button',{name:'Poprzednia',exact:true}).click();await page.getByRole('heading',{name:'Historia 1',exact:true}).waitFor();
 console.log('PASS request history uses keyset pagination in both directions');
 dailyFailure=true;await page.getByRole('button',{name:'Złóż wniosek',exact:true}).click();dialog=page.getByRole('dialog',{name:'Wniosek o miejsce na projekt'});
 await dialog.getByLabel('Nazwa projektu',{exact:true}).fill('Kolejny projekt');await dialog.getByLabel('Uzasadnienie').fill('Potrzebuję miejsca na ćwiczenia szkolne.');await dialog.getByLabel('Przeznaczenie strony').fill('Ćwiczenia HTML i CSS w szkole.');await dialog.getByRole('button',{name:'Wyślij wniosek'}).click();await dialog.getByText('Możesz złożyć najwyżej 5 wniosków dziennie.').waitFor();await dialog.getByRole('button',{name:'Anuluj',exact:true}).click();dailyFailure=false;
 requests=[makeRequest({project_name:'Zarezerwowany PHP',type:'php',status:'approved',reserved_storage_mb:500,expires_at:new Date(Date.now()+3600000).toISOString()})];capacity={total:{used:300,limit:300,available:0},static:{used:200,limit:200,available:0},php:{used:100,limit:100,available:0}};
 notifications=[{id:'notification-one',request_id:id,status:'approved',comment:'Zatwierdzono miejsce.',created_at:date}];
 await page.getByRole('button',{name:'Odśwież',exact:true}).click();await page.getByRole('heading',{name:'Zmiany statusu'}).waitFor();await page.getByRole('button',{name:'Oznacz jako przeczytane'}).click();await page.getByRole('heading',{name:'Zmiany statusu'}).waitFor({state:'hidden'});await page.getByRole('button',{name:'Utwórz z rezerwacji'}).click();dialog=page.getByRole('dialog',{name:'Nowy projekt'});await dialog.waitFor();await dialog.getByText('Korzystasz z własnej rezerwacji do',{exact:false}).waitFor();
 assert.ok(await dialog.getByLabel('Nazwa',{exact:true}).isEditable()===false);await dialog.getByPlaceholder('moj-projekt').fill('zarezerwowany-php');
 const create=dialog.getByRole('button',{name:'Utwórz projekt',exact:true});assert.equal(await create.isEnabled(),true);await create.click();await page.waitForURL(origin+'/projects/'+id);
 console.log('PASS approved owned reservation permits creation when public capacity is full');
 role='admin';requests=[makeRequest({username:'Uczen.test'})];await page.goto(origin+'/dashboard');await page.getByRole('button',{name:'Wnioski',exact:true}).click();await page.getByRole('heading',{name:'Wnioski o projekty'}).waitFor();await page.getByRole('button',{name:'Rozpatrz wniosek'}).click();dialog=page.getByRole('dialog',{name:'Rozpatrz wniosek'});await dialog.getByLabel('Decyzja').selectOption('approved');await dialog.getByLabel('Komentarz administratora').fill('Oczekiwanie na dostępne miejsce.');reviewFailure=true;await dialog.getByRole('button',{name:'Zapisz decyzję'}).click();await dialog.getByText('Limity konta lub platformy zmieniły się. Poproś o ponowne rozpatrzenie wniosku.').waitFor();reviewFailure=false;await dialog.getByRole('button',{name:'Zapisz decyzję'}).click();await page.getByText('Brak dostępnych zasobów. Wniosek pozostał w kolejce.').waitFor();await page.locator('[data-request-id]').getByText('W kolejce',{exact:true}).waitFor();
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Requests must fit mobile viewport');
 assert.deepEqual(errors,[]);assert.ok(calls.some(call=>call.path==='/api/admin/project-requests/'+id+'/review'&&call.body.status==='approved'));
 console.log('PASS admin review errors remain actionable and unavailable approval stays waiting; mobile fits');
 await context.close();
}finally{
 await browser?.close();
 if(server?.exitCode===null){const exited=new Promise(resolve=>server.once('exit',resolve));server.kill('SIGTERM');await exited}
}
