import assert from 'node:assert/strict';
import {readFile,mkdir,stat,writeFile,chmod} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {chromium} from 'playwright';

assert.equal(process.env.ZAWERTUN_DISPOSABLE_STACK,'true','Real browser tests require an explicitly disposable stack');
const origin=process.env.ZSTI_REAL_STACK_ORIGIN??'https://localhost:8443';
assert.equal(origin,'https://localhost:8443','Use the isolated VM forwarded to the approved loopback origin');
const credentialPath=process.env.ZSTI_REAL_STACK_CREDENTIALS;
assert.ok(credentialPath?.startsWith('/'),'Provide the private credentials fixture from tests/integration.mjs');
const info=await stat(credentialPath);
assert.ok(info.isFile()&&(info.mode&0o077)===0,'Fixture credentials must be a private regular file');
const {a:account}=JSON.parse(await readFile(credentialPath,'utf8'));
assert.match(account.username,/^testa_[a-f0-9]{8}$/);
assert.match(account.password,/^[a-f0-9]{40}$/);
assert.match(account.project_id,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const output=fileURLToPath(new URL('./test-results/real-stack/',import.meta.url));
await mkdir(output,{recursive:true});
await chmod(output,0o700);
const browser=await chromium.launch({headless:true,
 ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{}),
});
const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:1000}});
const checks=[],errors=[],external=[];
await context.route('**/*',route=>{
 const url=route.request().url();
 if(url.startsWith(origin+'/')||url.startsWith('blob:')||url.startsWith('data:'))return route.continue();
 external.push(new URL(url).origin);
 return route.abort();
});
const page=await context.newPage();
page.setDefaultTimeout(30000);
page.on('pageerror',error=>errors.push(String(error)));
const filename='zsti-browser-probe-'+randomBytes(6).toString('hex')+'.txt';
const content='ZSTI browser editor fixture '+randomBytes(12).toString('hex')+'\n';
const project='/projects/'+account.project_id;
let verified=false,created=false;
async function check(name,action){await action();checks.push(name);console.log('PASS '+name);}
try{
 await check('Local fixture account signs in through the actual Polish panel',async()=>{
  await page.goto(origin+'/login');
  await page.getByLabel('Nazwa użytkownika lub e-mail',{exact:true}).fill(account.username);
  await page.getByLabel('Hasło Zawertun Host',{exact:false}).fill(account.password);
  await page.getByRole('button',{name:'Zaloguj się →',exact:true}).click();
  await page.getByRole('heading',{name:'Witaj, '+account.username,exact:true}).waitFor();
  const me=await context.request.get(origin+'/api/me');
  assert.equal(me.status(),200);
  assert.equal((await me.json()).username,account.username);
  const response=await context.request.get(origin+'/api'+project);
  assert.equal(response.status(),200);
  const saved=await response.json();
  assert.equal(saved.slug,account.project_slug);
  assert.equal(saved.runtime,'php');
  assert.equal(saved.is_owner,true);
  verified=true;
 });
 await check('Monaco creates, edits and persists a real project file',async()=>{
  await page.goto(origin+project+'/files');
  await page.getByRole('button',{name:'Nowy plik',exact:true}).click();
  await page.getByRole('dialog').getByLabel('Nazwa',{exact:true}).fill(filename);
  await page.getByRole('dialog').getByRole('button',{name:'Zapisz',exact:true}).click();
  created=true;
  const editor=page.locator('.monaco-editor textarea.inputarea, .monaco-editor .native-edit-context');
  await editor.waitFor();
  await editor.focus();
  await page.keyboard.press('Control+A');
  await page.keyboard.insertText(content);
  const saved=page.waitForResponse(response=>response.url()===origin+'/api'+project+'/files'&&response.request().method()==='POST');
  await page.getByRole('button',{name:'Zapisz',exact:true}).click();
  assert.equal((await saved).status(),200);
  const response=await context.request.get(origin+'/api'+project+'/files?read=1&path='+encodeURIComponent(filename));
  assert.equal(response.status(),200);
  assert.equal(Buffer.from((await response.json()).base64,'base64').toString(),content);
  await page.screenshot({path:output+'/monaco.png',fullPage:true});
 });
 await check('The actual browser terminal exchanges data with the project container',async()=>{
  await page.goto(origin+project+'/terminal');
  await page.getByText('● Połączono',{exact:true}).waitFor();
  const input=page.locator('.terminal .xterm-helper-textarea');
  await input.focus();
  await input.pressSequentially("printf '%s%s\\n' ZSTI_BROWSER_ TERMINAL_OK");
  await input.press('Enter');
  await page.locator('.xterm-rows').filter({hasText:'ZSTI_BROWSER_TERMINAL_OK'}).waitFor();
  await page.screenshot({path:output+'/terminal.png',fullPage:true});
 });
 await check('Net2FTP is safely gated while native SFTP controls remain available',async()=>{
  await page.goto(origin+project+'/sftp');
  await page.getByText('Net2FTP jest wyłączony do zakończenia testów bezpieczeństwa.',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Otwórz Net2FTP',exact:true}).count(),0);
  assert.equal(await page.locator('iframe.net2ftp-frame').count(),0);
  await page.getByLabel('Klucz publiczny',{exact:true}).waitFor();
  await page.screenshot({path:output+'/net2ftp.png',fullPage:true});
 });
 await check('Support stores and displays a real fixture request',async()=>{
  await page.goto(origin+'/help');
  const message='Disposable browser support fixture '+randomBytes(6).toString('hex');
  await page.getByLabel('Wiadomość do administratora',{exact:true}).fill(message);
  await page.getByRole('button',{name:'Wyślij wiadomość',exact:true}).click();
  await page.getByText(message,{exact:true}).waitFor();
 });
 assert.deepEqual(external,[],'The isolated browser test must not contact external services');
 assert.deepEqual(errors,[]);
 await writeFile(output+'/results.json',JSON.stringify({fixtureOnly:false,disposableStack:true,checks,errors},null,2),{mode:0o600});
 console.log('ALL '+checks.length+' REAL STACK BROWSER CHECKS PASSED');
}finally{
 try{
  if(verified&&created){
   const response=await context.request.delete(origin+'/api'+project+'/files?path='+encodeURIComponent(filename),{headers:{Origin:origin}});
   assert.equal(response.status(),200,'The fixture project file must be removed');
  }
 }finally{await browser.close();}
}
