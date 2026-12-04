import assert from 'node:assert/strict';
import {test} from 'node:test';
import {base32,codeForStep,matchingStep} from '../src/totp.js';

test('base32 encodes the authenticator enrollment key',()=>{
 assert.equal(base32(Buffer.from('foobar')),'MZXW6YTBOI');
});

test('TOTP matches the six-digit suffix of RFC 6238 vectors',()=>{
 const key=Buffer.from('12345678901234567890');
 assert.equal(codeForStep(key,1),'287082');
 assert.equal(codeForStep(key,Math.floor(1111111109/30)),'081804');
});

test('TOTP accepts one step of clock skew and rejects stale or malformed codes',()=>{
 const key=Buffer.from('12345678901234567890');
 const now=3000000;
 assert.equal(matchingStep(key,codeForStep(key,99),now),99);
 assert.equal(matchingStep(key,codeForStep(key,101),now),101);
 assert.equal(matchingStep(key,codeForStep(key,98),now),null);
 assert.equal(matchingStep(key,'123',now),null);
});
