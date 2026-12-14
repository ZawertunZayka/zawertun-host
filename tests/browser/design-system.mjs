import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const origin=process.env.ZSTI_BROWSER_ORIGIN;
assert.equal(new URL(origin).hostname,'127.0.0.1');assert.equal(new URL(origin).protocol,'http:');
const output=fileURLToPath(new URL('./test-results/design/',import.meta.url));await mkdir(output,{recursive:true});
const terms=(await readFile(new URL('../../apps/frontend/src/terms.ts',import.meta.url),'utf8')).match(/TERMS_VERSION='([^']+)'/)[1];
const browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
const disk={scope:'account',allocated:true,used:1024**3,total:1200*1024**2,available:100*1024**2,files_available:1000};
const project={id:'123e4567-e89b-42d3-a456-426614174000',user_id:'fixture-owner',name:'Projekt szkolny',slug:'projekt-szkolny',hostname:'projekt-szkolny.example.test',runtime:'static',execution_mode:'static',status:'running',storage_mb:1200,memory_mb:128,is_owner:true,disk};
try{
 for(const theme of ['light','dark']){
  const context=await browser.newContext({viewport:{width:1440,height:1000},colorScheme:theme});
  let authenticated=false,capacityFail=false,full=false;const errors=[];
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await context.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;let body={},status=200;
   if(path==='/api/auth/options')body={mode:'microsoft',registrationOpen:false,schoolDomain:'zstigliwicepl.onmicrosoft.com'};
   else if(path==='/api/me'){status=authenticated?200:401;body=authenticated?{id:'fixture-owner',username:'Uczen.test',role:'user',terms_version:terms,max_projects:5,storage_mode:'account',storage_quota_mb:1200,project_storage_cap_mb:1200}:{error:'Unauthorized'};}
   else if(path==='/api/projects')body=[project];
   else if(path==='/api/theme')body={seasonalTheme:'default'};
   else if(path==='/api/account/storage')body=disk;
   else if(path==='/api/capacity'){
    status=capacityFail?503:200;
    body=capacityFail?{error:'unavailable'}:{total:{used:full?300:299,limit:300,available:full?0:1},static:{used:200,limit:200,available:0},php:{used:99,limit:100,available:1}};
   }else if(path==='/api/me/activity')body={activity:[]};
   else if(path.includes('/files'))body={files:[{name:'index.html',directory:false,symlink:false}]};
   else if(path.includes('/database'))body={count:0};
   else if(path.includes('/project-requests'))body={requests:[],total:0,notifications:[]};
   else{status=404;body={error:'Not found'};}
   await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  });
  const page=await context.newPage();page.on('pageerror',error=>errors.push(String(error)));
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'layout must fit viewport');
  await page.goto(origin+'/login');await page.getByRole('heading',{name:'Zaloguj się kontem szkolnym'}).waitFor();
  await fits();assert.equal(await page.locator('input[type=password]').count(),0);
  const contrast=await page.getByRole('button',{name:'Zaloguj się przez Microsoft'}).evaluate(element=>{
   const rgb=value=>value.match(/[\d.]+/g).slice(0,3).map(Number);
   const luminance=values=>values.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   const style=getComputedStyle(element),fg=luminance(rgb(style.color)),bg=luminance(rgb(style.backgroundColor));return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
  });assert.ok(contrast>=4.5,'primary action text contrast');
  await page.screenshot({path:`${output}/login-${theme}-desktop.png`,fullPage:true});
  await page.setViewportSize({width:390,height:844});await fits();await page.screenshot({path:`${output}/login-${theme}-mobile.png`,fullPage:true});
  await page.goto(origin+'/privacy');await page.getByRole('heading',{name:/Polityka prywatności/}).waitFor();
  const brandContrast=await page.locator('.terms-shell .brand').evaluate(element=>{
   const luminance=value=>value.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
   const bg=luminance(getComputedStyle(element.closest('.terms-shell')).backgroundColor);
   return [element,element.querySelector('b')].map(node=>{const fg=luminance(getComputedStyle(node).color);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)});
  });assert.ok(brandContrast.every(value=>value>=4.5),'public header identity contrast');
  authenticated=true;await page.setViewportSize({width:1440,height:1000});await page.goto(origin+'/dashboard');
  const capacity=page.getByRole('region',{name:'Miejsca na hosting'});await capacity.getByText('Wolne miejsca: 0 · limit 200').waitFor();
  await capacity.getByText('Wolne miejsca: 1 · limit 100').waitFor();await fits();
  const headingFont=await page.locator('h1').first().evaluate(async element=>{
   const sample='Zażółć gęślą jaźń';await document.fonts.load('700 30px Doto',sample);await document.fonts.ready;
   return {loaded:document.fonts.check('700 30px Doto',sample),family:getComputedStyle(element).fontFamily};
  });assert.equal(headingFont.loaded,true,'bundled Doto must load Polish characters');assert.match(headingFont.family,/\bDoto\b/,'workspace heading must use the dot-matrix font stack');
  const rail=page.getByRole('navigation',{name:'Szybka nawigacja',exact:true});
  await rail.waitFor({state:'visible'});assert.match(await rail.getAttribute('class'),/\bworkspace-rail\b/);
  for(const name of ['Przegląd','Projekty','Pliki','Bazy danych','Pomoc','Ustawienia'])await rail.getByRole('button',{name:`Skrót: ${name}`,exact:true}).waitFor({state:'visible'});
  const shortcut=rail.getByRole('button',{name:'Skrót: Projekty',exact:true});
  const before=await shortcut.boundingBox();
  await page.emulateMedia({reducedMotion:'no-preference'});
  await shortcut.hover();
  await page.waitForFunction(()=>{
   const icons=[...document.querySelectorAll('.rail-shortcuts button svg')];
   const scale=i=>new DOMMatrix(getComputedStyle(icons[i]).transform).a;
   return scale(1)>1.25&&scale(0)>1.08&&scale(2)>1.08&&scale(3)===1;
  });
  assert.deepEqual(await shortcut.boundingBox(),before,'hover must preserve the click target');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForFunction(()=>[...document.querySelectorAll('.rail-shortcuts button svg')]
   .every(icon=>getComputedStyle(icon).transform==='none'));
  await page.mouse.move(0,0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await rail.getByRole('button',{name:'Skrót: Projekty',exact:true}).focus();await page.keyboard.press('Enter');await page.waitForURL(/\/projects$/);await fits();
  await rail.getByRole('button',{name:'Skrót: Przegląd',exact:true}).click();await page.waitForURL(/\/dashboard$/);
  await page.setViewportSize({width:1100,height:1000});await rail.waitFor({state:'visible'});await fits();await page.setViewportSize({width:1440,height:1000});
  const updates=page.locator('details.updates-panel');assert.equal(await updates.getAttribute('open'),null);
  await updates.locator('summary').focus();await page.keyboard.press('Enter');assert.notEqual(await updates.getAttribute('open'),null);await page.keyboard.press('Enter');
  await page.screenshot({path:`${output}/dashboard-${theme}-desktop.png`,fullPage:true});
  await capacity.getByRole('link',{name:'Utwórz projekt PHP'}).click();const dialog=page.getByRole('dialog',{name:'Nowy projekt'});await dialog.waitFor();
  assert.equal(await dialog.getByLabel('Typ strony').inputValue(),'php');await dialog.getByRole('button',{name:'Anuluj',exact:true}).click();
  full=true;await page.goto(origin+'/dashboard');await capacity.getByText('Wolne miejsca: 0 · limit 100').waitFor();
  await capacity.getByRole('link',{name:'Złóż wniosek HTML/CSS/JS'}).click();await page.waitForURL(/\/requests\?create=1&type=static/);
  await page.getByRole('dialog',{name:'Wniosek o miejsce na projekt'}).waitFor();
  capacityFail=true;await page.goto(origin+'/dashboard');await capacity.getByText('Nie udało się sprawdzić dostępności.',{exact:false}).waitFor();
  capacityFail=false;full=false;await capacity.getByRole('button',{name:'Spróbuj ponownie'}).click();await capacity.getByText('Wolne miejsca: 1 · limit 100').waitFor();
  await page.setViewportSize({width:390,height:844});await rail.waitFor({state:'hidden'});await fits();
  const menu=page.getByRole('button',{name:'Otwórz menu',exact:true});await menu.waitFor({state:'visible'});
  assert.equal(await menu.getAttribute('aria-expanded'),'false');await menu.focus();await page.keyboard.press('Enter');
  assert.equal(await menu.getAttribute('aria-expanded'),'true');await fits();
  const sidebar=page.locator('aside');const projectNavigation=sidebar.getByRole('button',{name:'Projekty',exact:true});await projectNavigation.waitFor({state:'visible'});
  await projectNavigation.focus();await page.keyboard.press('Enter');await page.waitForURL(/\/projects$/);assert.equal(await menu.getAttribute('aria-expanded'),'false');await fits();
  await menu.focus();await page.keyboard.press('Space');assert.equal(await menu.getAttribute('aria-expanded'),'true');
  await sidebar.getByRole('button',{name:'Przegląd',exact:true}).focus();await page.keyboard.press('Enter');await page.waitForURL(/\/dashboard$/);assert.equal(await menu.getAttribute('aria-expanded'),'false');
  await menu.focus();await page.keyboard.press('Enter');assert.equal(await menu.getAttribute('aria-expanded'),'true');
  await page.getByRole('button',{name:'Zamknij menu',exact:true}).focus();await page.keyboard.press('Enter');assert.equal(await menu.getAttribute('aria-expanded'),'false');
  await rail.waitFor({state:'hidden'});await sidebar.waitFor({state:'hidden'});await fits();await page.screenshot({path:`${output}/dashboard-${theme}-mobile.png`,fullPage:true});
  assert.deepEqual(errors,[]);await context.close();console.log(`PASS design ${theme}: desktop/mobile, accessible shortcut rail, keyboard drawer, contrast, shared quota, PHP selection, full capacity, retry`);
 }
}finally{await browser.close()}
