import {test} from 'node:test';
import assert from 'node:assert/strict';
import {browserSession,managedSessions} from '../src/managedSession.js';

const route={host:'a.example.test',owner:'o',project:'p',epoch:'e',container:'c'};
const php='PHPSESSID=abcdefghijklmnopqrstuvwx';

test('signed browser sessions are private to the original project and reader',()=>{
 const sessions=managedSessions();
 const issued=sessions.downstream(route,[php+'; path=/'])!;
 assert.match(issued,/^__Host-zh-php=[A-Za-z0-9._-]+; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
 const pair=issued.split(';')[0];
 const token=browserSession('PHPSESSID=foreign; '+pair+'; __Host-zh=ignored')!;
 assert.equal(sessions.upstream(route,token),php);
 assert.equal(browserSession(pair+'; '+pair),undefined);
 assert.equal(sessions.upstream(route,'z'+token.slice(1)),undefined);
 assert.equal(managedSessions().upstream(route,token),undefined);
 for(const field of Object.keys(route)){
  assert.equal(sessions.upstream({...route,[field]:'other'},token),undefined);
 }
});

test('PHP cannot set panel cookies, scope cookies to siblings or weaken Strict',()=>{
 const sessions=managedSessions();
 for(const input of [['__Host-zh=panel'],[php,php],[php+'; Domain=example.test'],
  [php+'; Path=/admin'],[php+'; Max-Age=100'],[php+'; SameSite=None'],['PHPSESSID=short']]){
  assert.throws(()=>sessions.downstream(route,input),/PHP_UNSUPPORTED_COOKIE/);
 }
 assert.match(sessions.downstream(route,[php+'; SameSite=Strict'])!,/SameSite=Strict$/);
});
