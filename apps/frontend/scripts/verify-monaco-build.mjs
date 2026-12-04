import assert from 'node:assert/strict';
import {readFile,readdir,stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const dist=fileURLToPath(new URL('../dist/',import.meta.url));
const files=[];
async function visit(directory){
 for(const entry of await readdir(directory,{withFileTypes:true})){
  const path=join(directory,entry.name);
  if(entry.isDirectory())await visit(path);
  else files.push(path);
 }
}
await visit(dist);
assert.equal(await stat(join(dist,'vendor/monaco')).then(()=>true,()=>false),false,'Legacy Monaco AMD assets must not be published');
let patched=false;
for(const path of files.filter(path=>path.endsWith('.js'))){
 const source=await readFile(path,'utf8');
 assert.ok(!source.includes('3.4.17')&&!source.includes('3.4.18'),`Vulnerable sanitizer version remains in ${path}`);
 patched ||= source.includes('3.5.1');
}
assert.ok(patched,'The emitted JavaScript must contain the reviewed DOMPurify version');
for(const name of ['editor','json','css','html','ts']){
 assert.ok(files.some(path=>new RegExp(`/${name}\\.worker-[^/]+\\.js$`).test(path)),`Missing ${name} worker output`);
}
console.log('Verified emitted Monaco ESM: DOMPurify 3.5.1, five local workers, no legacy AMD assets');
