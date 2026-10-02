import {z} from 'zod';
export const slug=z.string().regex(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/).refine(x=>!['www','db','admin','api','dashboard','mail','host','sftp','pgadmin'].includes(x));
export const packages=z.array(z.enum(['curl','git','imagemagick','ffmpeg','zip','unzip'])).max(6).transform(x=>[...new Set(x)].sort());
export const extensions=z.array(z.enum(['mysqli','pdo_mysql','gd','curl','zip','mbstring'])).max(6);
export const loginIdentifier=z.union([z.string().trim().pipe(z.email().max(254)).transform(x=>x.toLowerCase()),z.string().regex(/^[a-zA-Z0-9_]{3,24}$/)]);
export function safePath(p:unknown){return z.string().max(1024).refine(x=>!x.startsWith('/')&&!x.includes('\\')&&!x.includes('\0')&&!x.split('/').some(y=>y==='..'||y==='.')).parse(p);}
export function allowedOrigin(origin:string|undefined,origins:string[]){return !!origin&&origins.includes(origin);}
export function projectTerminalOptions(slug:string){return {Cmd:['/bin/sh','-i'],User:'0:0',WorkingDir:'/var/www/html',AttachStdin:true,AttachStdout:true,AttachStderr:true,Tty:true,Env:['HOME=/root',`PS1=root@${slug}:/var/www/html# `]};}
