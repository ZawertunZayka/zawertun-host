import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MAX_AVATAR_BYTES,validateAvatarDataUrl} from '../src/avatar.js';

const data=(mime:string,bytes:Buffer)=>'data:image/'+mime+';base64,'+bytes.toString('base64');

test('accepts supported image signatures and preserves the validated data URL',()=>{
 const jpeg=Buffer.from([0xff,0xd8,0xff,0x00]);
 const png=Buffer.from([137,80,78,71,13,10,26,10,0]);
 const webp=Buffer.from('RIFFxxxxWEBP','ascii');
 for(const [mime,bytes] of [['jpeg',jpeg],['png',png],['webp',webp]] as const)assert.equal(validateAvatarDataUrl(data(mime,bytes)),data(mime,bytes));
});

test('rejects SVG, MIME mismatches, malformed base64 and empty images',()=>{
 for(const value of ['data:image/svg+xml;base64,PHN2Zz4=','data:image/jpeg;base64,PHN2Zz4=','data:image/png;base64,%%%','data:image/png;base64,']){
  assert.throws(()=>validateAvatarDataUrl(value),(error:any)=>error.statusCode===400);
 }
});

test('caps stored avatar images at 512 KiB',()=>{
 const tooLarge=Buffer.concat([Buffer.from([0xff,0xd8,0xff]),Buffer.alloc(MAX_AVATAR_BYTES)]);
 assert.throws(()=>validateAvatarDataUrl(data('jpeg',tooLarge)),(error:any)=>error.statusCode===400);
});
