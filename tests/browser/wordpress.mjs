// Local form regression only. Installation is checked separately against PHP and MariaDB.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

const origin=process.env.ZSTI_BROWSER_ORIGIN;
assert.equal(new URL(origin).hostname,'127.0.0.1');
const terms=(await readFile(new URL('../../apps/frontend/src/terms.ts',import.meta.url),'utf8')).match(/TERMS_VERSION='([^']+)'/)[1];
const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}});
 const errors=[],posts=[],password=randomUUID(),mib=1048576;
 page.on('pageerror',error=>errors.push(String(error)));
 page.setDefaultTimeout(10000);
 let enabled=false,space=512,files=5000;
 await page.route('**/*',async route=>{
  const request=route.request(),url=new URL(request.url());
  if(url.origin!==origin)return route.abort();
  if(!url.pathname.startsWith('/api/'))return route.continue();
  const responses={
   '/api/auth/options':{mode:'microsoft',registrationOpen:false},
   '/api/me':{id:'fixture',role:'user',username:'Uczen.test',email:null,terms_version:terms,wordpress_enabled:enabled,storage_mode:'account',storage_quota_mb:512,project_storage_cap_mb:512,max_projects:2},
   '/api/theme':{seasonalTheme:'default'},
   '/api/account/storage':{scope:'account',total:512*mib,available:space*mib,used:(512-space)*mib,files_available:files},
   '/api/projects':[],
   '/api/project-requests':{requests:[],total:0,next_cursor:null,notifications:[]},
   '/api/capacity':{total:{used:0,limit:300,available:300},static:{used:0,limit:200,available:200},php:{used:0,limit:100,available:100}},
  };
  if(url.pathname==='/api/projects'&&request.method()==='POST'){
   posts.push(request.postDataJSON());
   return route.fulfill({status:409,json:{error:posts.length===1?'WORDPRESS_INSTALL_FAILED':'Name already in use'}});
  }
  if(!(url.pathname in responses))return route.fulfill({status:404,json:{error:'Fixture route not found'}});
  return route.fulfill({json:responses[url.pathname]});
 });
 const dialog=page.getByRole('dialog',{name:'Nowy projekt'});
 const template=dialog.getByLabel('Szablon projektu PHP'),runtime=dialog.getByLabel('Typ strony');
 const submit=dialog.getByRole('button',{name:'Utwórz projekt'}),login=dialog.locator('[name=wpLogin]');
 async function open(){
  await page.goto(origin+'/projects?create=1&type=php');
  await dialog.getByText('100 wolnych z 100').waitFor();
  await dialog.getByText(/Wspólny dysk wszystkich projektów/).waitFor();
 }
 await open();assert.equal(await template.count(),0);
 enabled=true;
 for([space,files] of [[199,5000],[200,4999]]){
  await open();assert.equal(await template.inputValue(),'php');
  await template.selectOption('wordpress');
  await dialog.getByText(/Zwolnij miejsce na WordPressa/).waitFor();
  assert.ok(await submit.isDisabled());assert.equal(await login.count(),0);
  await template.selectOption('php');assert.ok(await submit.isEnabled());
 }
 space=200;files=5000;await open();
 await dialog.getByLabel('Nazwa',{exact:true}).fill('Gazetka szkolna');
 await dialog.getByPlaceholder('moj-projekt').fill('gazetka');
 await template.selectOption('wordpress');
 await login.fill('Redaktor');assert.equal(await login.evaluate(el=>el.checkValidity()),false);
 await login.fill('redaktor_12');
 const email=dialog.getByLabel('E-mail administratora WordPressa');
 assert.equal(await email.inputValue(),'');assert.equal(await email.evaluate(el=>el.checkValidity()),false);
 await email.fill('redaktor');assert.equal(await email.evaluate(el=>el.checkValidity()),false);
 await email.fill('redaktor@example.test');
 const secret=dialog.locator('[name=wpPassword]'),repeat=dialog.locator('[name=wpRepeat]');
 await secret.fill('two words '+password);assert.equal(await secret.evaluate(el=>el.checkValidity()),false);
 await secret.fill(password);await repeat.fill(randomUUID());await submit.click();
 await dialog.getByText('Hasła do WordPressa muszą być identyczne.').waitFor();
 assert.equal(posts.length,0);
 await repeat.fill(password);await submit.click();
 await dialog.getByText(/Nie udało się zainstalować WordPressa/).waitFor();
 const fields={name:'Gazetka szkolna',slug:'gazetka',runtime:'php',execution_mode:'docker'};
 assert.deepEqual(posts,[{...fields,wordpress:{login:'redaktor_12',email:'redaktor@example.test',password}}]);
 assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
 await runtime.selectOption('static');assert.equal(await template.count(),0);assert.equal(await secret.count(),0);
 await runtime.selectOption('php');assert.equal(await template.inputValue(),'php');
 await submit.click();await dialog.getByText('Ta nazwa jest już zajęta.').waitFor();
 assert.deepEqual(posts[1],fields);assert.deepEqual(errors,[]);
 console.log('PASS WordPress opt-in, disk and inode limits, mobile validation, nested credentials and plain PHP fallback');
}finally{await browser.close()}
