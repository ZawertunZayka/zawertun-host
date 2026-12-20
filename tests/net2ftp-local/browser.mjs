import assert from 'node:assert/strict';
import {chromium,firefox} from 'playwright';
import {readFileSync,statSync} from 'node:fs';
const work=process.env.PG_HOST;
assert.equal(process.env.ZAWERTUN_DISPOSABLE_STACK,'true');
assert.match(work,/^\/tmp\/zsti-net2ftp-[a-zA-Z0-9]{8}$/);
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
 assert.ok(statSync(work+'/jail/files/sub/created-test').isDirectory());
 await page.reload();
 await frame.locator('input[title^="Przyślij nowe pliki"]').click();
 const file='upload-test.txt',content=Buffer.from('original net2ftp upload żółć');
 await frame.locator('input[name="file[]"]').setInputFiles({name:file,mimeType:'text/plain',buffer:content});
 await frame.locator('#UploadForm a[title^=Wyślij]').click();
 await frame.getByText(file,{exact:false}).first().waitFor();
 assert.deepEqual(readFileSync(work+'/jail/files/'+file),content);
 await page.reload();
 await frame.getByText(file,{exact:true}).click();
 const editor=frame.locator('textarea[name=text]');
 assert.equal(await editor.inputValue(),content.toString());
 const edit='Zapisano plik żółć';
 await editor.fill(edit);
 await Promise.all([page.waitForResponse(r=>r.url()===url+path&&r.request().method()==='POST'),
  frame.locator('#EditForm a[title^=Zapisz]').click()]);
 assert.equal(readFileSync(work+'/jail/files/'+file,'utf8'),edit);
 await page.getByText('Wyloguj',{exact:true}).click();
 await page.locator('[name=password]').waitFor();
 assert.equal((await context.request.get(url+'/api/net2ftp/session')).status(),401);
 assert.deepEqual(errors,[]);
 console.log('PASS Net2FTP 1.4b login, opaque frame, navigation, mkdir, exact upload, UTF-8 edit and logout');
}finally{await browser.close()}
