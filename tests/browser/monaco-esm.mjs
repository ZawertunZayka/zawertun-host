// Actual production build + mocked local API; no hosting server is contacted.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';

const frontend=fileURLToPath(new URL('../../apps/frontend/',import.meta.url));
const vite=fileURLToPath(new URL('../../apps/frontend/node_modules/vite/bin/vite.js',import.meta.url));
const port=Number(process.env.ZSTI_MONACO_TEST_PORT??4187);
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535);
const origin=`http://127.0.0.1:${port}`;
const server=spawn(process.execPath,[vite,'preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:frontend,stdio:['ignore','pipe','pipe']});
let output='';
const read=chunk=>{output=(output+chunk).slice(-4096);};
server.stdout.on('data',read);server.stderr.on('data',read);
let browser,page;
const errors=[];
const id='123e4567-e89b-42d3-a456-426614174000';
const terms=(await readFile(new URL('../../apps/frontend/src/terms.ts',import.meta.url),'utf8')).match(/TERMS_VERSION='([^']+)'/)[1];
const files=new Map([
 ['index.html','<main>Fixture</main>'],
 ['app.ts','const value: number = "wrong";'],
 ['data.json','{"value": }'],
 ['style.css','a { dis'],
 ['index.php','<?php echo "fixture";'],
]);
const project={id,name:'Projekt testowy',slug:'fixture',hostname:'fixture.example.test',runtime:'php',execution_mode:'docker',status:'running',is_owner:true,memory_mb:128,storage_mb:500,created_at:'2026-12-01T10:00:00Z',disk:{used:100,total:524288000}};
try{
 for(let attempt=0;;attempt++){
  if(server.exitCode!==null)throw new Error(`Preview exited: ${output}`);
  if(await fetch(origin).then(response=>response.ok,()=>false))break;
  if(attempt===200)throw new Error(`Preview startup timeout: ${output}`);
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 browser=await chromium.launch({headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{})});
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 const requested=[],workerFailures=[];
 context.on('request',request=>requested.push(request.url()));
 context.on('requestfailed',request=>{if(request.url().includes('.worker-'))workerFailures.push(request.url());});
 await context.route('**/api/**',async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;
  if(url.origin!==origin){await route.abort();return;}
  let body={},status=200;
  if(path==='/api/auth/options')body={mode:'microsoft',registrationOpen:false,schoolDomain:'zstigliwicepl.onmicrosoft.com'};
  else if(path==='/api/me')body={id:'fixture-user',username:'Uczen.test',role:'user',max_projects:1,terms_version:terms,storage_quota_mb:500,project_storage_cap_mb:500};
  else if(path==='/api/theme')body={seasonalTheme:'default'};
  else if(path==='/api/projects')body=[project];
  else if(path==='/api/projects/'+id)body=project;
  else if(path==='/api/projects/'+id+'/files'){
   if(request.method()==='POST'){
    const data=request.postDataJSON();assert.equal(data.op,'write');files.set(data.path,data.content);body={ok:true};
   }else if(url.searchParams.get('read')==='1')body={content:files.get(url.searchParams.get('path'))};
   else body={files:[...files].map(([name,value])=>({name,directory:false,symlink:false,size:Buffer.byteLength(value)}))};
  }else if(path==='/api/projects/'+id+'/database')body=[];
  else{status=404;body={error:'Fixture route not found'};}
  await route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
 });
 page=await context.newPage();
 page.on('pageerror',error=>errors.push(String(error)));
 page.setDefaultTimeout(30000);
 await page.goto(`${origin}/projects/${id}/files`);
 await page.locator('.file-name').filter({hasText:'index.html'}).waitFor();
 assert.ok(!requested.some(url=>url.includes('MonacoCodeEditor-')),'Editor chunk must remain lazy before a file is opened');
 await page.locator('.file-name').filter({hasText:'index.html'}).click();
 const editor=page.locator('.monaco-editor textarea.inputarea, .monaco-editor .native-edit-context');
 await editor.waitFor();
 await editor.focus();await page.keyboard.press('Control+A');await page.keyboard.insertText('ul>li*3');await page.keyboard.press('Tab');
 await page.locator('.view-lines').filter({hasText:'<ul>'}).waitFor();
 const save=page.waitForResponse(response=>response.url()===`${origin}/api/projects/${id}/files`&&response.request().method()==='POST');
 await page.keyboard.press('Control+S');await save;
 console.log('PASS production edit, snippet and Ctrl+S');
 assert.match(files.get('index.html'),/<ul>\s*<li><\/li>\s*<li><\/li>\s*<li><\/li>\s*<\/ul>/,'Custom abbreviation expansion and Ctrl+S must keep working');
 for(const name of ['app.ts','data.json']){
  await page.locator('.explorer-file').filter({hasText:name}).click();
  await page.locator(`.monaco-surface[aria-label="Edytor kodu: ${name}"] .squiggly-error`).first().waitFor();
  console.log('PASS diagnostics '+name);
 }
 await page.locator('.explorer-file').filter({hasText:'style.css'}).click();
 // Opening a new file awaits the API read and remounts Monaco. The previous
 // file's input remains briefly available, so a global editor locator can send
 // shortcuts to that stale model instead of the requested language.
 const cssSurface=page.locator('.monaco-surface[aria-label="Edytor kodu: style.css"]');
 await cssSurface.locator('.view-lines').filter({hasText:'a { dis'}).waitFor();
 await cssSurface.locator('textarea.inputarea, .native-edit-context').focus();
 await page.keyboard.press('Control+End');await page.keyboard.press('Control+Space');
 await page.locator('.suggest-widget.visible').waitFor();
 await page.locator('.suggest-widget.visible .monaco-list-row').filter({hasText:'display'}).first().waitFor();
 await page.keyboard.press('Escape');
 await page.locator('.explorer-file').filter({hasText:'index.html'}).click();
 const htmlSurface=page.locator('.monaco-surface[aria-label="Edytor kodu: index.html"]');
 await htmlSurface.locator('.view-lines').filter({hasText:'<ul>'}).waitFor();
 await htmlSurface.locator('textarea.inputarea, .native-edit-context').focus();
 await page.keyboard.press('Control+A');await page.keyboard.insertText('<di');await page.keyboard.press('Control+Space');
 await page.locator('.suggest-widget.visible .monaco-list-row').filter({hasText:'div'}).first().waitFor();
 await page.keyboard.press('Escape');
 await page.locator('.explorer-file').filter({hasText:'index.php'}).click();
 await page.locator('.monaco-surface[aria-label="Edytor kodu: index.php"] .view-lines').waitFor();
 for(const language of ['html','css','json','ts'])assert.ok(requested.some(url=>url.includes(`/${language}.worker-`)),`${language} worker must actually load`);
 assert.ok(!requested.some(url=>url.includes('/vendor/monaco/')||new URL(url).hostname.includes('jsdelivr')),'No legacy AMD or CDN editor requests');
 assert.deepEqual(workerFailures,[]);
 assert.deepEqual(errors,[]);
 console.log('PASS production Monaco ESM: lazy load, edit/save, snippets, PHP language, HTML/CSS completions, JSON/TypeScript diagnostics and local workers');
}catch(error){
 console.error('Browser errors:',errors);
 if(page)console.error((await page.locator('body').innerText()).slice(-1800));
 throw error;
}finally{
 await browser?.close();
 if(server.exitCode===null){const exited=new Promise(resolve=>server.once('exit',resolve));server.kill('SIGTERM');await exited;}
}
