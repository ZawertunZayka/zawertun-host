import type {Sql} from 'postgres';
type ProjectRoute={id:string;slug:string;runtime:string;execution_mode?:string;status:string};
import {projectLabel as validSlug} from './projectLabel.js';
const validDomain=(value:string)=>value.length<=253&&value.split('.').every(label=>label.length>0&&label.length<=63&&/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
const validId=(value:string)=>/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);

// Cloudflare terminates TLS. The origin also receives HTTPS visits over HTTP.
// Use only the configured destination, never the incoming Host as a redirect.
export function edgeRedirect(domain:string){
 if(!validDomain(domain))throw Error('INVALID_REDIRECT_DOMAIN');
 return ` @insecure header X-Forwarded-Proto http\n redir @insecure https://${domain}{uri} 308`;
}

export function projectProxySite(project:ProjectRoute,baseDomain:string):string|null{
 if(project.status==='deleting'||!validId(project.id)||!validSlug(project.slug)||!validDomain(baseDomain))return null;
 const domain=`${project.slug}.${baseDomain}`;
 if(!validDomain(domain))return null;
 const opening=`http://${domain} {\n${edgeRedirect(domain)}`;
 const mode=project.execution_mode??'docker';
 if(mode==='docker')return `${opening}\n reverse_proxy zh-p-${project.id}:8080\n}\n`;
 if(mode==='shared_php'&&project.runtime==='php'&&project.status==='running')return `${opening}\n root * /srv/projects/${project.id}\n php_fastcgi unix//run/php-projects/${project.id}.sock\n file_server\n}\n`;
 if(mode==='static'&&project.runtime==='static'&&project.status==='running')return `${opening}\n rewrite * /_public/${project.id}{uri}\n reverse_proxy backend:3000\n}\n`;
 return null;
}

/** Authoritative source for generated routes, including direct PHP paths that
 * do not cross the backend per request. Never publish blocked-owner routes. */
export async function routingProjects(sql:Sql):Promise<ProjectRoute[]>{
 const rows=await sql<ProjectRoute[]>`select p.id,p.slug,p.runtime,p.execution_mode,p.status from projects p join users u on u.id=p.user_id where p.status in ('running','stopped') and not u.disabled and (not u.banned or (u.banned_until is not null and u.banned_until<=now()))`;
 return Array.from(rows);
}

/** Managed school subdomains only. Requires the additive runtime intent schema.
 * Resolve again after wake and connection setup. Never reuse a previous result
 * across requests or fall back to a legacy route on a failed lookup. */
export function managedPhpResolver(sql:Sql,baseDomain:string){
 if(!validDomain(baseDomain)||baseDomain!==baseDomain.toLowerCase())throw Error('INVALID_PHP_BASE_DOMAIN');
 const suffix='.'+baseDomain;
 return async(host:string)=>{
  if(host.length>253||!host.endsWith(suffix))return null;
  const slug=host.slice(0,-suffix.length);
  if(!validSlug(slug))return null;
  const rows=await sql<{
   project:string;owner:string;container:string|null;runtime:string;mode:string;status:string;
   epoch:string;revision:string;eligible:boolean;
  }[]>`
   select p.id as project,p.user_id as owner,p.container_id as container,
          p.runtime,p.execution_mode as mode,p.status,i.epoch,i.revision::text as revision,
          not u.disabled and (not u.banned or (u.banned_until is not null and u.banned_until<=now())) as eligible
   from projects p join users u on u.id=p.user_id
   join rust_project_intents i on i.project_id=p.id
   where p.slug=${slug} and i.desired='enabled' and p.status='running'
     and p.runtime='php' and p.execution_mode='docker' limit 2`;
  const row=rows[0];
  if(rows.length!==1||!row.eligible||!row.container||!/^[a-f0-9]{64}$/.test(row.container))return null;
  return {...row,container:row.container,host};
 };
}

// Dedicated Caddy route only after the manager owns this project. A missing
// gateway must never fall back to the project's private Docker address.
export function managedPhpSite(project:ProjectRoute,baseDomain:string):string|null{
 if(project.runtime!=='php'||project.execution_mode!=='docker'||project.status!=='running'||
    !validId(project.id)||!validSlug(project.slug)||baseDomain!==baseDomain.toLowerCase())return null;
 const host=project.slug+'.'+baseDomain;
 if(!validDomain(host))return null;
 return `http://${host} {
${edgeRedirect(host)}
 reverse_proxy unix//run/zh-gateway/gateway.sock {
  header_up Host ${host}
  header_up -Authorization
  header_up -Proxy-Authorization
  header_up -X-Forwarded-Host
  transport http {
   dial_timeout 2s
   response_header_timeout 50s
   max_conns_per_host 64
   keepalive 4s
   compression off
  }
 }
 handle_errors {
  header Cache-Control "private, no-store"
  header Retry-After 5
  respond "Środowisko PHP jest chwilowo niedostępne." 503
 }
}
`;
}
