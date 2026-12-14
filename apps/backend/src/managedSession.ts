import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

type Scope={host:string;project:string;owner:string;epoch:string;container:string};
const name='__Host-zh-php';
const flags='; Path=/; Secure; HttpOnly; SameSite=Lax';

// Extract one browser token only. Raw panel credentials never enter the reader.
export function browserSession(header?:string){
 const cookies=header?.split(';').map(c=>c.trim()).filter(c=>c.startsWith(name+'='));
 return cookies?.length===1?cookies[0].slice(name.length+1):undefined;
}

// A fresh private reader invalidates previous tokens. No session table or
// shared panel signing key. Never sign arbitrary PHP cookie names or domains.
export function managedSessions(){
 const key=randomBytes(32);
 function tag(scope:Scope,id:string){
  return createHmac('sha256',key).update(JSON.stringify([
   scope.host,scope.owner,scope.project,scope.epoch,scope.container,id,
  ])).digest('base64url');
 }
 function upstream(scope:Scope,token?:string){
  const match=token?.match(/^([a-zA-Z0-9,-]{16,128})\.([a-zA-Z0-9_-]{43})$/);
  if(!match||!timingSafeEqual(Buffer.from(match[2]),Buffer.from(tag(scope,match[1]))))return undefined;
  return 'PHPSESSID='+match[1];
 }
 function downstream(scope:Scope,headers?:string[]){
  if(!headers)return undefined;
  if(headers.length!==1)throw Error('PHP_UNSUPPORTED_COOKIE');
  const [pair,...attributes]=headers[0].split(';').map(s=>s.trim());
  const clearing=/^PHPSESSID=(deleted)?$/.test(pair)&&attributes.some(a=>/^max-age=0$/i.test(a));
  const options=clearing?attributes.filter(a=>!/^max-age=0$/i.test(a)&&
   !/^expires=Thu, 01 Jan 1970 00:00:0[01] GMT$/i.test(a)):attributes;
  if(options.some(a=>! /^(path=\/|secure|httponly|samesite=(lax|strict))$/i.test(a))){
   throw Error('PHP_UNSUPPORTED_COOKIE');
  }
  if(clearing)return name+'=; Max-Age=0'+flags;
  const id=pair.match(/^PHPSESSID=([a-zA-Z0-9,-]{16,128})$/)?.[1];
  if(!id)throw Error('PHP_UNSUPPORTED_COOKIE');
  const strict=attributes.some(a=>/^samesite=strict$/i.test(a));
  return name+'='+id+'.'+tag(scope,id)+(strict?flags.replace('Lax','Strict'):flags);
 }
 return {upstream,downstream};
}
