import {Readable} from 'node:stream';

export type StaticProject={id:string;slug:string;runtime:string;execution_mode:string;status:string}|null;
export type StaticFileResponse={statusCode:number;headers:Record<string,string|string[]|undefined>;body:Readable};
export type StaticFileTransport=(projectId:string,relativePath:string,method:'GET'|'HEAD')=>Promise<StaticFileResponse>;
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
 return Boolean(project&&requestHost&&base&&project.runtime==='static'&&project.execution_mode==='static'&&project.status==='running'&&/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(project.slug)&&requestHost===`${project.slug}.${base}`);
}

export async function serveStaticProjectFile(project:StaticProject,requestHost:string|undefined,relativePath:string,baseDomain:string,transport:StaticFileTransport,reply:Reply,method:'GET'|'HEAD'='GET'):Promise<unknown>{
 if(!matches(project,requestHost??'',baseDomain))return reply.code(404).send();
 let storagePath:string;try{storagePath=staticStorageRequestPath(project.id,relativePath);}catch{return reply.code(404).send();}
 let result:StaticFileResponse;
 try{result=await transport(project.id,storagePath,method);}catch{return reply.code(502).send('Static content unavailable');}
 if(result.statusCode!==200){result.body.destroy();return reply.code(result.statusCode===404?404:502).send(result.statusCode===404?undefined:'Static content unavailable');}
 const contentType=result.headers['content-type'];const contentLength=result.headers['content-length'];const cacheControl=result.headers['cache-control'];
 if(typeof contentType==='string')reply.header('Content-Type',contentType);
 if(typeof contentLength==='string'&&/^\d{1,9}$/.test(contentLength))reply.header('Content-Length',contentLength);
 reply.header('X-Content-Type-Options','nosniff').header('Cache-Control',typeof cacheControl==='string'&&cacheControl.length<80?cacheControl:'no-cache');
 if(method==='HEAD'){result.body.destroy();return reply.code(200).send();}
 return reply.code(200).send(result.body);
}
