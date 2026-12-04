import {z} from 'zod';
const blockedProjectWords=['kurwa','kurwy','kurw','chuj','huj','pierd','jeb','zjeb','suka','suki','blyat','bljat','pizd','hui','huy','mudak','pidor','fuck','fucking','shit','bitch','cunt','nazi','hitler'];
const publicFigureNames=['putin','trump','biden','obama','zelensky','zelenski','lukashenko','netanyahu','macron','scholz','tusk','duda','kaczynski','nawrocki','xijinping','kimjongun','erdogan','orban','modi','reagan','clinton','stalin','mussolini'];
const confusables:Record<string,string>={а:'a',е:'e',ё:'e',о:'o',р:'p',с:'c',х:'x',у:'y',і:'i',ј:'j',к:'k',м:'m',т:'t',в:'b',н:'h'};
export function blockedProjectSlug(value:string){const normalized=value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[аеёорсхуіјкмтвн]/g,c=>confusables[c]||c);const tokens=normalized.split(/[-0-9]+/).filter(Boolean),joined=tokens.join('');const nameMatch=publicFigureNames.some(name=>{const parts=name.split('-');for(let start=0;start<tokens.length;start++){let candidate='';for(let end=start;end<tokens.length&&candidate.length<=name.length;end++){candidate+=tokens[end];if(candidate===parts.join(''))return true;if(candidate.length>=name.length)break;}}return false;});return nameMatch||blockedProjectWords.some(word=>joined.includes(word));}
export const slug=z.string().regex(/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/).refine(x=>!['www','db','admin','api','dashboard','mail','host','sftp','pgadmin'].includes(x)).refine(x=>!blockedProjectSlug(x),{message:'PROJECT_SLUG_BLOCKED'});
export const packages=z.array(z.enum(['curl','git','imagemagick','ffmpeg','zip','unzip'])).max(6).transform(x=>[...new Set(x)].sort());
export const extensions=z.array(z.enum(['mysqli','pdo_mysql','gd','curl','zip','mbstring'])).max(6);
export const accountUsername=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{1,23}$/);
export const loginIdentifier=z.union([z.string().trim().pipe(z.email().max(254)).transform(x=>x.toLowerCase()),accountUsername]);
export function safePath(p:unknown){return z.string().max(1024).refine(x=>!x.startsWith('/')&&!x.includes('\\')&&!x.includes('\0')&&!x.split('/').some(y=>y==='..'||y==='.')).parse(p);}
export function allowedOrigin(origin:string|undefined,origins:string[]){return !!origin&&origins.includes(origin);}
export function projectTerminalOptions(slug:string){return {Cmd:['/bin/sh','-i'],User:'1000:1000',WorkingDir:'/var/www/html',AttachStdin:true,AttachStdout:true,AttachStderr:true,Tty:true,Env:['HOME=/var/www/html',`PS1=project@${slug}:/var/www/html$ `]};}
