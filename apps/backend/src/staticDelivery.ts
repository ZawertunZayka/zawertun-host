import {Readable} from 'node:stream';

export type StaticProject={id:string;slug:string;runtime:string;execution_mode:string;status:string;ownerBlocked?:boolean}|null;
export type StaticFileResponse={statusCode:number;headers:Record<string,string|string[]|undefined>;body:Readable};
export type StaticRequestHeaders=Record<string,string|string[]|undefined>;
const forwardedNames=['range','if-range','if-none-match','if-modified-since'] as const;
export function selectStaticHeaders(input:StaticRequestHeaders):Record<string,string>{
 const result:Record<string,string>={};let total=0;
 for(const name of forwardedNames){
  const value=input[name];if(value===undefined)continue;
  if(typeof value!=='string'||value.length>1024||/[\r\n\0]/.test(value))throw new Error('Invalid static headers');
  total+=value.length;if(total>4096)throw new Error('Invalid static headers');result[name]=value;
 }
 return result;
}
export type StaticFileTransport=(projectId:string,relativePath:string,method:'GET'|'HEAD',headers?:StaticRequestHeaders)=>Promise<StaticFileResponse>;
type Reply={code(status:number):Reply;header(name:string,value:string):Reply;send(payload?:unknown):unknown};

export function normalizeRequestHost(host:unknown):string|null{
 if(typeof host!=='string'||host.length<1||host.length>254||host!==host.trim())return null;
 let value=host.toLowerCase();if(value.endsWith('.'))value=value.slice(0,-1);
 if(value.length>253||!/^[a-z0-9.-]+$/.test(value))return null;
 const labels=value.split('.');if(labels.some(label=>label.length<1||label.length>63||! /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)))return null;
 return value;
}

export function staticStorageRequestPath(projectId:string,relativePath:string):string{
 if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(projectId))throw new Error('Invalid project ID');
 if(typeof relativePath!=='string'||relativePath.length>2048||relativePath.includes('\\')||relativePath.includes('\0'))throw new Error('Invalid static path');
 const suffix=relativePath.startsWith('/')?relativePath:`/${relativePath}`;
 if(suffix.startsWith('//')||suffix.includes('?')||suffix.includes('#')||!/^[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/.test(suffix))throw new Error('Invalid static path');
 return `/public/${projectId}${suffix||'/'}`;
}

function matches(project:StaticProject,host:string,baseDomain:string):project is NonNullable<StaticProject>{
 const requestHost=normalizeRequestHost(host),base=normalizeRequestHost(baseDomain);
 return Boolean(project&&requestHost&&base&&project.ownerBlocked!==true&&project.runtime==='static'&&project.execution_mode==='static'&&project.status==='running'&&/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(project.slug)&&requestHost===`${project.slug}.${base}`);
}

export async function serveStaticProjectFile(project:StaticProject,requestHost:string|undefined,relativePath:string,baseDomain:string,transport:StaticFileTransport,reply:Reply,method:'GET'|'HEAD'='GET',requestHeaders:StaticRequestHeaders={}):Promise<unknown>{
 if(!matches(project,requestHost??'',baseDomain))return reply.code(404).send();
 let storagePath:string;try{storagePath=staticStorageRequestPath(project.id,relativePath);}catch{return reply.code(404).send();}
 let forwarded:Record<string,string>;try{forwarded=selectStaticHeaders(requestHeaders);}catch{return reply.code(400).send('Nieprawidłowe nagłówki żądania.');}
 let result:StaticFileResponse;
 try{result=await transport(project.id,storagePath,method,forwarded);}catch{return reply.code(502).send('Static content unavailable');}
 const status=result.statusCode;
 if(![200,206,304,416].includes(status)){
  result.body.destroy();
  if(status===404)return reply.code(404).send();
  if(status===503)return reply.header('Retry-After','1').header('Cache-Control','no-store').code(503).send('Static content unavailable');
  return reply.code(502).send('Static content unavailable');
 }
 const value=(name:string)=>{const v=result.headers[name];return typeof v==='string'?v:undefined;};
 const contentRange=value('content-range');
 if((status===206&&(!forwarded.range||!contentRange||!/^bytes \d+-\d+\/\d+$/.test(contentRange)))||
    (status===416&&(!contentRange||!/^bytes \*\/\d+$/.test(contentRange)))){
  result.body.destroy();return reply.code(502).send('Static content unavailable');
 }
 const contentType=value('content-type'),contentLength=value('content-length'),etag=value('etag'),modified=value('last-modified');
 if(contentType&&contentType.length<200)reply.header('Content-Type',contentType);
 if(contentLength&&/^\d{1,9}$/.test(contentLength))reply.header('Content-Length',contentLength);
 if(etag&&etag.length<256&&/^(?:W\/)?"[\x21\x23-\x7e]*"$/.test(etag))reply.header('ETag',etag);
 if(modified&&modified.length<128&&Number.isFinite(Date.parse(modified)))reply.header('Last-Modified',modified);
 if(value('accept-ranges')==='bytes')reply.header('Accept-Ranges','bytes');
 if(contentRange&&contentRange.length<100)reply.header('Content-Range',contentRange);
 // Revalidate public files until route invalidation/CDN purge is implemented.
 reply.header('X-Content-Type-Options','nosniff').header('Cache-Control','no-cache');
 if(method==='HEAD'||status===304||status===416){result.body.destroy();return reply.code(status).send();}
 return reply.code(status).send(result.body);
}
