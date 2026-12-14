import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {runtimeActivityClient} from '../src/runtimeActivity.js';

const [path,project,owner]=process.argv.slice(2);
const acquire=runtimeActivityClient(path);
const kinds=['http','sftp','terminal','background'] as const;
await assert.rejects(acquire({owner:randomUUID(),project,kind:'http'}),/UNAVAILABLE/);
const handles=[];
for(let i=0;i<16;i++){
 handles.push(await acquire({owner,project,kind:kinds[i%4]}));
}
await assert.rejects(acquire({owner,project,kind:'terminal'}),/UNAVAILABLE/);
await Promise.all([handles[0].confirmFinished(),handles[0].confirmFinished()]);
const next=await acquire({owner,project,kind:'http'});
await Promise.all([next,...handles.slice(1)].map(h=>h.confirmFinished()));
