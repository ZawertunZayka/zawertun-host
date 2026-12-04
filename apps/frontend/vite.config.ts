import {defineConfig} from 'vite';
import {fileURLToPath} from 'node:url';

// Monaco 0.58 embeds a vendored DOMPurify source copy as well as declaring the
// npm dependency. Rebuilding the ESM entry with an exact import alias replaces
// that copy; an npm override alone cannot repair its prebuilt min/vs bundle.
export default defineConfig({
 resolve:{alias:[{
  find:'./dompurify/dompurify.js',
  replacement:fileURLToPath(new URL('./node_modules/dompurify/dist/purify.es.mjs',import.meta.url)),
 }]},
 worker:{format:'es'},
 plugins:[{
  name:'reject-vendored-monaco-sanitizer',
  enforce:'pre',
  load(id){
   if(id.replaceAll('\\','/').endsWith('/monaco-editor/esm/vs/base/browser/dompurify/dompurify.js')){
    throw new Error('Unpatched Monaco sanitizer reached the bundle; check the DOMPurify ESM alias');
   }
  },
 }],
});
