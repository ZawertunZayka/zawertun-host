import assert from 'node:assert/strict';
import {readFile,rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const frontend=new URL('../',import.meta.url);
const purify=JSON.parse(await readFile(new URL('node_modules/dompurify/package.json',frontend),'utf8'));
assert.equal(purify.version,'3.4.18','The frontend requires the reviewed DOMPurify patch');
// Only the old, ignored generated AMD copy is removed. Vite must not publish
// its vulnerable prebuilt sanitizer alongside the repaired ESM chunks.
await rm(fileURLToPath(new URL('public/vendor/monaco/',frontend)),{recursive:true,force:true});
