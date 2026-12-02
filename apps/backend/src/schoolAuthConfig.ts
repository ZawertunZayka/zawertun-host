import {readFileSync} from 'node:fs';
import {z} from 'zod';
import {accountUsername} from './security.js';

export const schoolDomain='zstigliwicepl.onmicrosoft.com';
export const microsoftCallbackPath='/api/auth/microsoft/callback';
export type AuthMode='legacy'|'microsoft'|'school_email';

export function isSchoolEmail(address:string):boolean{
 return z.email().safeParse(address).success && address.toLowerCase().endsWith('@'+schoolDomain);
}

export function schoolUsernameFromEmail(address:string):string|null{
 if(!isSchoolEmail(address))return null;
 const local=address.slice(0,address.lastIndexOf('@')).normalize('NFKC').replace(/[^A-Za-z0-9]/g,'');
 if(local.length<3)return null;
 const candidate=`${local[0].toUpperCase()}.${local[1].toUpperCase()}${local.slice(2).toLowerCase()}`.slice(0,24);
 return accountUsername.safeParse(candidate).success?candidate:null;
}

export function readMicrosoftConfig(env:NodeJS.ProcessEnv,panelOrigin:string){
 const id=z.guid().transform(value=>value.toLowerCase());
 const values=z.object({
  MICROSOFT_CLIENT_ID:id,
  MICROSOFT_TENANT_ID:id,
  MICROSOFT_REDIRECT_URI:z.url(),
  MICROSOFT_ALLOWED_DOMAIN:z.literal(schoolDomain).default(schoolDomain),
  MICROSOFT_ALLOWED_GROUP_ID:z.union([id,z.literal('')]).default(''),
 }).parse(env);
 const callback=new URL(values.MICROSOFT_REDIRECT_URI);
 if(callback.protocol!=='https:'||callback.href!==new URL(microsoftCallbackPath,panelOrigin).href){
  throw new Error('MICROSOFT_REDIRECT_URI must be the HTTPS callback on PANEL_ORIGIN');
 }
 const value=env.MICROSOFT_CLIENT_SECRET;
 const file=env.MICROSOFT_CLIENT_SECRET_FILE;
 if(Boolean(value)===Boolean(file))throw new Error('Configure one Microsoft application secret source');
 const secret=(file?readFileSync(file,'utf8').trim():value!);
 if(secret.length<16||secret.length>4096||/\s/.test(secret))throw new Error('Invalid Microsoft application secret');
 return {
  clientId:values.MICROSOFT_CLIENT_ID,
  tenantId:values.MICROSOFT_TENANT_ID,
  callback,
  groupId:values.MICROSOFT_ALLOWED_GROUP_ID,
  secret,
 };
}
export type MicrosoftConfig=ReturnType<typeof readMicrosoftConfig>;
