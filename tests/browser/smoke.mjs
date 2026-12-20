import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const output=fileURLToPath(new URL('./test-results/',import.meta.url));
await mkdir(output,{recursive:true});
const origin=process.env.ZSTI_BROWSER_ORIGIN??'http://127.0.0.1:4179';
const target=new URL(origin);
assert.equal(target.protocol,'http:','Browser fixtures require the local development server');
assert.equal(target.hostname,'127.0.0.1','Browser fixtures must not target a public deployment');
assert.equal(target.origin,origin,'Use a bare loopback origin');
const browser=await chromium.launch({headless:true,
 ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{}),
});
const checks=[];
let mode='microsoft',registered=false,authOptionsFail=false,oauthUrl='https://login.microsoftonline.com/test-tenant/oauth2/v2.0/authorize?state=test-state&code_challenge=test-challenge';
let user=null,sessionRows=[];
let accessEnabled=false;
let project=null,net2ftpPath='https://attacker.example.test/steal';
const calls=[];
const errors=[];
const context=await browser.newContext({viewport:{width:1440,height:1000},colorScheme:'light'});
await context.route('**/api/**',async route=>{
 const request=route.request();const path=new URL(request.url()).pathname;const data=request.postDataJSON();
 calls.push({path,method:request.method(),data});
 let status=200,body={};
 if(path==='/api/auth/options'){
  if(authOptionsFail){status=503;body={error:'Unavailable'};}
  else body={mode,registrationOpen:registered,schoolDomain:'zstigliwicepl.onmicrosoft.com'};
 }else if(path==='/api/theme')body={seasonalTheme:'default'};
 else if(path==='/api/me'){if(user)body=user;else{status=401;body={error:'Sign in required'};}}
 else if(path==='/api/projects')body=project?[project]:[];
 else if(project&&path==='/api/projects/'+project.id)body=project;
 else if(project&&path==='/api/projects/'+project.id+'/net2ftp/access'){
  if(request.method()==='PUT')accessEnabled=true;
  if(request.method()==='DELETE')accessEnabled=false;
  body={login:user.username,slug:project.slug,enabled:accessEnabled};
 }
 else if(project&&path==='/api/projects/'+project.id+'/net2ftp')body={path:net2ftpPath};
 else if(path==='/api/capacity')body={total:{used:1,limit:300,available:299},static:{used:1,limit:200,available:199},php:{used:0,limit:100,available:100}};
 else if(path==='/api/support/messages')body={messages:[]};
 else if(path==='/api/me/activity')body={activity:[]};
 else if(path==='/api/me/sessions')body=sessionRows;
 else if(path.startsWith('/api/me/sessions/')&&request.method()==='DELETE'){
  sessionRows=sessionRows.filter(row=>row.id!==path.split('/').at(-1));body={ok:true};
 }else if(path==='/api/auth/microsoft/start')body={url:oauthUrl};
 else if(path==='/api/auth/emergency'){status=401;body={error:'Invalid credentials'};}
 else if(path==='/api/auth/password/request')body={ok:true};
 else if(path==='/api/auth/password/reset')body={ok:true};
 else if(path==='/api/public/status')body={backend:'ok',postgres:'ok',mariadb:'unavailable',docker:'ok',storage:'ok',checkedAt:'2026-12-01T14:00:00Z'};
 else if(path==='/api/public/abuse'){
  if(data?.url?.includes('unknown')){status=400;body={error:'REPORT_SITE_NOT_FOUND'};}
  else{status=201;body={id:'123e4567-e89b-42d3-a456-426614174000'};}
 }else{status=404;body={error:'Not found'};}
 await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
});
await context.route('https://login.microsoftonline.com/**',route=>route.fulfill({status:200,contentType:'text/html',body:'<p>Test identity provider destination</p>'}));
await context.route(origin+'/_net2ftp/**',route=>route.fulfill({status:200,contentType:'text/html',body:'<p>Menedżer plików projektu testowego</p>'}));
const page=await context.newPage();
page.on('pageerror',error=>errors.push(String(error)));
async function check(name,action){await action();checks.push(name);console.log('PASS '+name);}
async function noOverflow(){assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow');}
try{
 await check('Microsoft login desktop has no password field and Polish school guidance',async()=>{
  await page.goto(origin+'/login');await page.getByRole('heading',{name:'Zaloguj się kontem szkolnym'}).waitFor();
  assert.equal(await page.locator('input[type=password]').count(),0);
  assert.match(await page.locator('body').innerText(),/Hasło szkolne wpisujesz wyłącznie na stronie Microsoft/);
  await noOverflow();await page.screenshot({path:output+'/login-desktop.png',fullPage:true});
 });
 await check('School login changes theme and preserves responsive layout on mobile',async()=>{
  await page.getByRole('button',{name:/Zmień motyw/}).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
  await page.setViewportSize({width:390,height:844});await noOverflow();
  await page.screenshot({path:output+'/login-mobile-dark.png',fullPage:true});
 });
 await check('Existing account linking requests the local hosting password explicitly',async()=>{
  await page.getByRole('button',{name:'Połącz istniejące konto Zawertun Host'}).click();
  const localPassword=page.getByLabel('Dotychczasowe hasło Zawertun Host');await localPassword.waitFor();
  assert.equal(await page.locator('input[type=password]').count(),1);
  await page.getByLabel('Dotychczasowy login lub e-mail Zawertun Host').fill('existing_user');
  await localPassword.fill('isolated-local-password');
  oauthUrl='https://attacker.example.test/steal';
  await page.getByRole('button',{name:'Połącz i przejdź do Microsoft'}).click();
  await page.getByRole('alert').waitFor();
  assert.equal(new URL(page.url()).origin,origin);
  const call=calls.filter(row=>row.path==='/api/auth/microsoft/start').at(-1);
  assert.deepEqual(call.data,{linkTo:{identifier:'existing_user',password:'isolated-local-password'}});
  await noOverflow();await page.screenshot({path:output+'/link-mobile.png',fullPage:true});
 });
 await check('Normal Microsoft authorization sends no password and navigates to Microsoft',async()=>{
  oauthUrl='https://login.microsoftonline.com/test-tenant/oauth2/v2.0/authorize?state=test-state&code_challenge=test-challenge';
  await page.getByRole('button',{name:'Wróć do logowania',exact:true}).click();
  await page.getByRole('button',{name:'Zaloguj się przez Microsoft'}).click();
  await page.waitForURL('https://login.microsoftonline.com/**');
  assert.deepEqual(calls.filter(row=>row.path==='/api/auth/microsoft/start').at(-1).data,{});
 });
 await check('Emergency administrator URL remains accessible with local password and TOTP',async()=>{
  await page.goto(origin+'/admin/emergency');
  await page.getByRole('heading',{name:'Awaryjne logowanie administratora'}).waitFor();
  await page.getByLabel('Login administratora').fill('emergency_admin');
  await page.getByLabel('Lokalne hasło administratora').fill('local-emergency-password');
  await page.getByLabel('Kod z aplikacji').fill('123456');
  await page.getByRole('button',{name:'Zaloguj się jako administrator'}).click();
  await page.getByRole('alert').waitFor();
  assert.match(await page.getByRole('alert').innerText(),/Nieprawidłowy login lub hasło/);
  await noOverflow();await page.screenshot({path:output+'/emergency-mobile.png',fullPage:true});
 });
 await check('Privacy, status and abuse remain public during authentication settings outage',async()=>{
  authOptionsFail=true;
  for(const [path,heading] of [['/privacy','Polityka prywatności ZSTI Host'],['/status','Stan usług ZSTI Host'],['/report-abuse','Zgłoś nadużycie']]){
   await page.goto(origin+path);await page.getByRole('heading',{name:heading,exact:true}).waitFor();await noOverflow();
   assert.equal(await page.locator('input[type=password]').count(),0);
  }
  authOptionsFail=false;
 });
 await check('Abuse form displays server error and confirmed saved report',async()=>{
  await page.getByLabel('Adres strony').fill('https://unknown.zawertun.com/');
  await page.getByLabel('Opis naruszenia').fill('Isolated browser test report with enough characters.');
  await page.getByRole('button',{name:'Wyślij zgłoszenie'}).click();
  await page.getByRole('alert').waitFor();
  assert.match(await page.getByRole('alert').innerText(),/nie należy do projektu/);
  await page.getByLabel('Adres strony').fill('https://sample.zawertun.com/');
  await page.getByRole('button',{name:'Wyślij zgłoszenie'}).click();
  await page.getByRole('heading',{name:'Zgłoszenie zostało zapisane'}).waitFor();
  assert.match(await page.getByRole('status').innerText(),/123e4567/);
  await noOverflow();
 });
 await check('Public status distinguishes failed service and offers refresh',async()=>{
  await page.goto(origin+'/status');
  await page.getByText('Chwilowo niedostępne',{exact:true}).waitFor();
  assert.equal(await page.getByText('Działa prawidłowo',{exact:true}).count(),4);
  await page.getByRole('button',{name:'Sprawdź ponownie'}).click();
  await page.getByRole('button',{name:'Sprawdź ponownie'}).waitFor();
  await page.screenshot({path:output+'/status-mobile.png',fullPage:true});
 });
 await check('School email fallback offers an independent hosting password and recovery',async()=>{
  mode='school_email';registered=true;
  await page.goto(origin+'/register');
  await page.getByRole('heading',{name:'Utwórz konto'}).waitFor();
  assert.match(await page.locator('body').innerText(),/osobnego hasła do Zawertun Host/);
  await page.getByRole('button',{name:'Masz już konto? Zaloguj się'}).click();
  await page.getByRole('button',{name:'Nie pamiętasz hasła?'}).click();
  await page.getByRole('heading',{name:'Odzyskaj dostęp do konta'}).waitFor();
  await page.getByLabel('Adres e-mail').fill('student@zstigliwicepl.onmicrosoft.com');
  await page.getByRole('button',{name:'Wyślij link'}).click();
  await page.getByRole('status').waitFor();assert.match(await page.getByRole('status').innerText(),/Jeśli adres należy/);
 });
 await check('Password reset rejects mismatch, consumes fragment and shows success',async()=>{
  await page.goto(origin+'/reset-password#token='+'a'.repeat(43));
  await page.getByRole('heading',{name:'Ustaw nowe hasło'}).waitFor();
  await page.getByLabel('Nowe hasło',{exact:true}).fill('new-local-password');
  await page.getByLabel('Powtórz hasło').fill('different-local-password');
  await page.getByRole('button',{name:'Zapisz hasło'}).click();
  await page.getByRole('alert').waitFor();assert.match(await page.getByRole('alert').innerText(),/różnią się/);
  await page.getByLabel('Powtórz hasło').fill('new-local-password');
  await page.getByRole('button',{name:'Zapisz hasło'}).click();
  await page.getByRole('status').waitFor();assert.match(await page.getByRole('status').innerText(),/Hasło zostało zmienione/);
  assert.equal(new URL(page.url()).hash,'');
 });
 await check('Authenticated panel keeps support and removes messenger, calls and retired route',async()=>{
  user={id:'123e4567-e89b-42d3-a456-426614174000',username:'fixture_student',role:'user',
   email:null,terms_version:'2026-12-01',max_projects:12,storage_quota_mb:51200,supporter:false};
  const firstRequest=calls.length;
  await page.setViewportSize({width:1440,height:1000});
  await page.goto(origin+'/dashboard');
  await page.getByRole('heading',{name:'Witaj, fixture_student',exact:true}).waitFor();
  assert.equal(await page.locator('aside nav').getByRole('button',{name:/Wiadomości|Czaty|Połączenia/}).count(),0);
  assert.equal(await page.locator('audio,video').count(),0);
  await page.getByRole('button',{name:'Pomoc',exact:true}).click();
  await page.getByRole('heading',{name:'Pomoc i kontakt',exact:true}).waitFor();
  await page.getByRole('heading',{name:'Czat z administratorem',exact:true}).waitFor();
  await page.goto(origin+'/messages');
  await page.getByRole('heading',{name:'Witaj, fixture_student',exact:true}).waitFor();
  assert.equal(await page.locator('[class*=messenger],audio,video').count(),0);
  assert.ok(calls.slice(firstRequest).every(request=>!request.path.startsWith('/api/messenger')));
  await noOverflow();
  await page.screenshot({path:output+'/dashboard-without-messenger.png',fullPage:true});
 });
 await check('Retired messenger service worker unregisters itself',async()=>{
  const scope=await page.evaluate(async()=>{
   const registration=await navigator.serviceWorker.register('/sw.js');
   return registration.scope;
  });
  await page.waitForFunction(async scope=>!(await navigator.serviceWorker.getRegistrations()).some(registration=>registration.scope===scope),scope);
  assert.equal(await page.evaluate(async()=> (await navigator.serviceWorker.getRegistrations()).length),0);
 });
 await check('Net2FTP keeps the current origin and rejects an unexpected frame target',async()=>{
  project={id:'223e4567-e89b-42d3-a456-426614174000',name:'Projekt testowy',slug:'browser-test',
   hostname:'browser-test.example.test',runtime:'php',execution_mode:'docker',status:'running',net2ftp_enabled:true,
   is_owner:true,permissions:{},packages:'[]',storage_mb:4096,memory_mb:128};
  await page.goto(origin+'/projects/'+project.id+'/sftp');
  await page.getByRole('button',{name:'Otwórz Net2FTP',exact:true}).click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('iframe.net2ftp-frame').count(),0);
  net2ftpPath='/_net2ftp/'+project.id+'/';
  await page.getByRole('button',{name:'Otwórz Net2FTP',exact:true}).click();
  const frame=page.locator('iframe.net2ftp-frame');
  await frame.waitFor();
  assert.equal(await frame.getAttribute('src'),net2ftpPath);
  assert.equal(await frame.evaluate(element=>new URL(element.src).origin),origin);
  assert.equal(await frame.getAttribute('sandbox'),'allow-scripts allow-forms allow-downloads');
 });
 await check('Only the project password form enables a standalone link, and revocation removes it',async()=>{
  const link=page.getByRole('link',{name:/Strona logowania Net2FTP/});
  assert.equal(await link.count(),0);
  const secret=randomUUID();
  await page.getByLabel('Nowe hasło projektu').fill(secret);
  await page.getByLabel('Powtórz hasło').fill(randomUUID());
  await page.getByRole('button',{name:'Ustaw hasło'}).click();
  await page.getByText('Hasła muszą być identyczne.').waitFor();
  assert.equal(accessEnabled,false);
  await page.getByLabel('Powtórz hasło').fill(secret);
  await page.getByRole('button',{name:'Ustaw hasło'}).click();
  await link.waitFor();
  assert.equal(await link.getAttribute('href'),'/net2ftp?projekt=browser-test');
  assert.equal(await page.getByLabel('Nowe hasło projektu').inputValue(),'');
  await page.getByRole('button',{name:'Wyłącz dostęp'}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Wyłącz',exact:true}).click();
  await link.waitFor({state:'detached'});
  assert.equal(accessEnabled,false);
 });
 await check('Net2FTP release gate preserves SFTP and removes the active start button',async()=>{
  project.net2ftp_enabled=false;
  await page.goto(origin+'/projects/'+project.id+'/sftp');
  await page.getByText('Net2FTP jest wyłączony do zakończenia testów bezpieczeństwa.',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Otwórz Net2FTP',exact:true}).count(),0);
  assert.equal(await page.locator('iframe.net2ftp-frame').count(),0);
  await page.getByLabel('Klucz publiczny',{exact:true}).waitFor();
 });
 await check('A disabled Net2FTP deep link never collects a password',async()=>{
  await page.goto(origin+'/net2ftp');
  await page.getByText('Net2FTP jest wyłączony na tym serwerze.').waitFor();
  assert.equal(await page.locator('input[type=password]').count(),0);
 });
 assert.deepEqual(errors,[]);
 await writeFile(output+'/results.json',JSON.stringify({fixtureOnly:true,checks,errors},null,2));
 console.log('ALL '+checks.length+' BROWSER CHECKS PASSED');
}finally{await browser.close();}
