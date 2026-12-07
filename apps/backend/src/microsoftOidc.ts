import * as oidc from 'openid-client';
import {z} from 'zod';
import {isSchoolEmail,type MicrosoftConfig} from './schoolAuthConfig.js';

export const microsoftIssuer=(tenantId:string)=>`https://login.microsoftonline.com/${tenantId}/v2.0`;
export type SchoolIdentity={tenantId:string;objectId:string;preferredUsername:string};
export type OidcFlow={state:string;verifier:string;nonce:string};
const guid=z.guid().transform(value=>value.toLowerCase());
const claimsSchema=z.object({
 tid:guid,
 oid:guid,
 ver:z.literal('2.0'),
 acct:z.union([z.literal('0'),z.literal(0)]),
 preferred_username:z.string().max(254).refine(isSchoolEmail),
 idp:z.string().optional(),
 groups:z.array(guid).optional(),
});

export function schoolIdentity(claims:unknown,settings:Pick<MicrosoftConfig,'tenantId'|'groupId'>):SchoolIdentity{
 const subject=claimsSchema.safeParse(claims);
 if(!subject.success)throw new Error('School membership required');
 const {tid,oid,idp,groups,preferred_username}=subject.data;
 if(tid!==settings.tenantId)throw new Error('School tenant required');
 if(idp&&idp!==microsoftIssuer(tid)&&idp!==`https://sts.windows.net/${tid}/`)throw new Error('External identities are unavailable');
 if(settings.groupId&&!groups?.includes(settings.groupId))throw new Error('Student group membership required');
 return {tenantId:tid,objectId:oid,preferredUsername:preferred_username};
}

export async function exchangeMicrosoftCode(client:oidc.Configuration,callback:URL,flow:OidcFlow,settings:Pick<MicrosoftConfig,'tenantId'|'groupId'>){
 const tokens=await oidc.authorizationCodeGrant(client,callback,{
  expectedState:flow.state,
  expectedNonce:flow.nonce,
  pkceCodeVerifier:flow.verifier,
  idTokenExpected:true,
 });
 return schoolIdentity(tokens.claims(),settings);
}

export function microsoftOidc(settings:MicrosoftConfig){
 let discovery:Promise<oidc.Configuration>|undefined;
 function client(){
  discovery??=oidc.discovery(new URL(microsoftIssuer(settings.tenantId)),settings.clientId,
   {id_token_signed_response_alg:'RS256'},oidc.ClientSecretPost(settings.secret),
   {timeout:8,execute:[oidc.enableNonRepudiationChecks]}).catch(error=>{discovery=undefined;throw error;});
  return discovery;
 }
 return {
  async authorize(flow:OidcFlow){
   return oidc.buildAuthorizationUrl(await client(),{
    redirect_uri:settings.callback.href,
    response_type:'code',
    response_mode:'query',
    scope:'openid profile',
    code_challenge_method:'S256',
    code_challenge:await oidc.calculatePKCECodeChallenge(flow.verifier),
    state:flow.state,
    nonce:flow.nonce,
    prompt:'select_account',
   });
  },
  async identify(callback:URL,flow:OidcFlow){
   return exchangeMicrosoftCode(await client(),callback,flow,settings);
  },
 };
}
