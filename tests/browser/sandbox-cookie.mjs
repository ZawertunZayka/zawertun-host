import assert from 'node:assert/strict';
import https from 'node:https';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';

const directory=await mkdtemp(join(tmpdir(),'zsti-sandbox-cookie-'));
let server,browser;
try{
 const key=join(directory,'key.pem'),cert=join(directory,'cert.pem');
 execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=localhost','-days','1','-keyout',key,'-out',cert],{stdio:'ignore'});
 const requests=[];
 server=https.createServer({key:await readFile(key),cert:await readFile(cert)},(req,res)=>{
  requests.push({path:req.url,cookie:req.headers.cookie??null,origin:req.headers.origin??null});
  res.setHeader('content-type','text/html');
  if(req.url==='/'){
   res.setHeader('set-cookie','__Host-fixture=probe; Path=/; Secure; HttpOnly; SameSite=Strict');
   res.end('<iframe sandbox="allow-scripts allow-forms" src="/frame"></iframe>');
  }else if(req.url==='/frame'){
   res.end('<form action="/posted" method="post"><button>Post fixture</button></form>');
  }else res.end('Fixture received');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 browser=await chromium.launch({headless:true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?{executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{}),
 });
 const page=await browser.newPage({ignoreHTTPSErrors:true});
 await page.goto('https://127.0.0.1:'+server.address().port+'/');
 await page.frameLocator('iframe').getByRole('button',{name:'Post fixture'}).click();
 await page.frameLocator('iframe').getByText('Fixture received').waitFor();
 const initial=requests.find(request=>request.path==='/frame');
 const posted=requests.find(request=>request.path==='/posted');
 assert.equal(initial.cookie,'__Host-fixture=probe');
 assert.equal(posted.cookie,null,'A sandboxed form must not rely on the platform Strict session cookie');
 assert.equal(posted.origin,'null');
 const output=fileURLToPath(new URL('./test-results/',import.meta.url));
 await mkdir(output,{recursive:true});
 await writeFile(join(output,'sandbox-cookie.json'),JSON.stringify({fixtureOnly:true,requests:[initial,posted]},null,2));
 console.log('PASS sandboxed opaque-origin form omits the Strict session cookie');
}finally{
 await browser?.close();
 if(server)await new Promise(resolve=>server.close(resolve));
 await rm(directory,{recursive:true,force:true});
}
