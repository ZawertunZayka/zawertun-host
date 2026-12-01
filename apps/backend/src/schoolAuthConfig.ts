import {readFileSync} from 'node:fs';
import {z} from 'zod';

export const schoolDomain='zstigliwicepl.onmicrosoft.com';
export const microsoftCallbackPath='/api/auth/microsoft/callback';
export type AuthMode='legacy'|'microsoft'|'school_email';

export function isSchoolEmail(address:string):boolean{
 return z.email().safeParse(address).success && address.toLowerCase().endsWith('@'+schoolDomain);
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
