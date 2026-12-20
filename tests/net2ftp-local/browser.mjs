import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {chromium,firefox} from 'playwright';
import {readFileSync,statSync,existsSync} from 'node:fs';
const work=process.env.PG_HOST;
assert.equal(process.env.ZAWERTUN_DISPOSABLE_STACK,'true');
assert.match(work,/^\/tmp\/zsti-net2ftp-[a-zA-Z0-9]{8}$/);
// The hosted fixture stores its project on the SFTP container's tmpfs.
// Verify each operation there as the unprivileged project account.
const sftp=process.env.LAB_SFTP_ID;
if(sftp){
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 assert.match(sftp,/^[a-f0-9]{64}$/);
}
function verifyEntry(name,kind){
 if(sftp){
  const check=kind==='missing'?['!','-e']:[kind==='directory'?'-d':'-f'];
  execFileSync('docker',['exec','-u','1000:1000',sftp,'test',...check,'/srv/files/'+name]);
 }else{
  const path=work+'/jail/files/'+name;
  if(kind==='missing')assert.equal(existsSync(path),false);
  else if(kind==='directory')assert.ok(statSync(path).isDirectory());
  else assert.ok(statSync(path).isFile());
 }
}
function readEntry(name,encoding){
 if(!sftp)return readFileSync(work+'/jail/files/'+name,encoding);
 return execFileSync('docker',['exec','-u','1000:1000',sftp,'cat','/srv/files/'+name],{encoding});
}
const browser=process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE
 ?await firefox.launch({executablePath:process.env.PLAYWRIGHT_FIREFOX_EXECUTABLE})
 :await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});
try{
 console.log(browser.browserType().name(),browser.version());
 const context=await browser.newContext({ignoreHTTPSErrors:true});
 const page=await context.newPage();
 page.setDefaultTimeout(10000);
 const url='https://localhost:19443',errors=[];
 await context.route('**/*',route=>{
  if(route.request().url().startsWith(url+'/'))return route.continue();
  errors.push('Off-site request');
  return route.abort();
 });
 page.on('pageerror',()=>errors.push('Page error'));
 page.on('console',e=>{if(e.text().includes('Content Security Policy'))errors.push('CSP violation')});
 await page.goto(url+'/net2ftp?projekt=lab-project');
 await page.locator('[name=username]').fill('Lab.Owner');
 await page.locator('[name=password]').fill(readFileSync(work+'/web-password','utf8').trim());
 await page.locator('form button').click();
 const frame=page.frameLocator('iframe');
 await frame.getByText('probe.txt',{exact:true}).waitFor();
 const path=await page.locator('iframe').getAttribute('src');
 assert.equal(await page.locator('iframe').getAttribute('sandbox'),'allow-scripts allow-forms allow-downloads');
 assert.equal(await frame.locator('body').evaluate(()=>self.origin),'null');
 assert.equal(await frame.locator('input[name=password_encrypted]').evaluateAll(inputs=>inputs.every(i=>!i.value)),true);
 assert.equal((await context.request.get(url+'/api/me')).status(),401);
 assert.equal((await context.request.get(url+path)).status(),403);
 await frame.locator('td.browse_col_dirfilename').filter({hasText:'sub'}).click();
 await frame.getByText('Drzewo katalogów:',{exact:false}).filter({hasText:'sub'}).first().waitFor();
 await frame.locator('input[title^="Utwórz nowy katalog"]').click();
 await frame.locator('input[name="newNames[1]"]').fill('created-test');
 await frame.locator('#NewDirForm a[title^=Wyślij]').click();
 await frame.getByText('created-test',{exact:false}).first().waitFor();
 verifyEntry('sub/created-test','directory');
 await page.reload();
 await frame.locator('input[title^="Przyślij nowe pliki"]').click();
 const file='upload-test.txt',content=Buffer.from('original net2ftp upload żółć');
 await frame.locator('input[name="file[]"]').setInputFiles({name:file,mimeType:'text/plain',buffer:content});
 await frame.locator('#UploadForm a[title^=Wyślij]').click();
 await frame.getByText(file,{exact:false}).first().waitFor();
 assert.deepEqual(readEntry(file),content);
 await page.reload();
 await frame.getByText(file,{exact:true}).click();
 const editor=frame.locator('textarea[name=text]');
 assert.equal(await editor.inputValue(),content.toString());
 const edit='Zapisano plik żółć';
 await editor.fill(edit);
 await Promise.all([page.waitForResponse(r=>r.url()===url+path&&r.request().method()==='POST'),
  frame.locator('#EditForm a[title^=Zapisz]').click()]);
 assert.equal(readEntry(file,'utf8'),edit);
 const selectFile=async name=>{
  await page.reload();
  await frame.locator('tr[id^=row]').filter({hasText:name}).locator('input[type=checkbox]').check();
 };
 const renamed='renamed.txt';
 await selectFile(file);
 await frame.locator('input[accesskey=o]').click();
 await frame.locator('#RenameForm input[name="newNames[1]"]').fill(renamed);
 await Promise.all([page.waitForResponse(r=>r.url()===url+path&&r.request().method()==='POST'),
  frame.locator('#RenameForm a[title^=Wyślij]').click()]);
 assert.equal(readEntry(renamed,'utf8'),edit);
 verifyEntry(file,'missing');
 await selectFile(renamed);
 await frame.locator('input[accesskey=d]').click();
 await frame.locator('#CopyMoveDeleteForm').waitFor();
 verifyEntry(renamed,'file');
 await Promise.all([page.waitForResponse(r=>r.url()===url+path&&r.request().method()==='POST'),
  frame.locator('#CopyMoveDeleteForm a[title^=Wyślij]').click()]);
 verifyEntry(renamed,'missing');
 assert.equal(readEntry('probe.txt','utf8'),'test\n');
 await page.getByText('Wyloguj',{exact:true}).click();
 await page.locator('[name=password]').waitFor();
 assert.equal((await context.request.get(url+'/api/net2ftp/session')).status(),401);
 assert.deepEqual(errors,[]);
 console.log('PASS Net2FTP 1.4b login, opaque frame, navigation, mkdir, exact upload, UTF-8 edit, rename, confirmed deletion and logout');
}finally{await browser.close()}
