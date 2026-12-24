import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const port=Number(process.env.ZSTI_BROWSER_PORT??4179);
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535,'Use an unoccupied local test port between 1024 and 65535');
const origin=`http://127.0.0.1:${port}`;
process.env.ZSTI_BROWSER_ORIGIN=origin;
const frontend=fileURLToPath(new URL('../../apps/frontend/',import.meta.url));
const vite=fileURLToPath(new URL('../../apps/frontend/node_modules/vite/bin/vite.js',import.meta.url));
const server=spawn(process.execPath,[vite,'--host','127.0.0.1','--port',String(port),'--strictPort'],{
 cwd:frontend,stdio:['ignore','pipe','pipe'],env:{...process.env,NO_COLOR:'1'},
});
let output='';
const read=chunk=>{output=(output+chunk.toString()).slice(-8192);};
server.stdout.on('data',read);server.stderr.on('data',read);
try{
 await new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(new Error(`Vite startup timed out\n${output}`)),30000);
  const done=error=>{
   clearTimeout(timer);server.stdout.off('data',ready);server.off('error',failed);server.off('exit',exited);
   error?reject(error):resolve();
  };
  const ready=chunk=>{if(chunk.toString().includes(origin))done();};
  const failed=error=>done(error);
  const exited=code=>done(new Error(`Vite exited with ${code}\n${output}`));
  server.stdout.on('data',ready);server.once('error',failed);server.once('exit',exited);
 });
 await import('./smoke.mjs');
 await import('./project-requests.mjs');
 await import('./wordpress.mjs');
 await import('./design-system.mjs');
}finally{
 if(server.exitCode===null){
  const exited=new Promise(resolve=>server.once('exit',resolve));
  server.kill('SIGTERM');
  await exited;
 }
}
