export function readNet2FtpEnabled(env:Record<string,string|undefined>):boolean{
 const value=env.NET2FTP_ENABLED??'false';
 if(!['true','false'].includes(value))throw new Error('NET2FTP_ENABLED must be true or false');
 if(value==='true'&&env.ZAWERTUN_DISPOSABLE_STACK!=='true'){
  throw new Error('Net2FTP is restricted to explicitly disposable test stacks until security acceptance');
 }
 return value==='true';
}
