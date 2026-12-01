import {randomUUID} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import {z} from 'zod';
import {sql} from './db.js';
import {healthSnapshot} from './health.js';

const status=z.enum(['new','reviewing','resolved','dismissed']);
const reportBody=z.object({
 url:z.url().max(2048).refine(value=>{
  const url=new URL(value);
  return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.port;
 }),
 category:z.enum(['phishing','malware','illegal','other']),
 description:z.string().trim().min(20).max(4000),
 email:z.union([z.email().max(254),z.literal('')]).optional(),
});

export function registerPublicApi(app:FastifyInstance){
 app.get('/api/public/status',async()=>healthSnapshot());
 app.post('/api/public/abuse',{bodyLimit:8192,config:{rateLimit:{max:3,timeWindow:'1 hour'}}},async(req,reply)=>{
  const report=reportBody.parse(req.body);
  const hostname=new URL(report.url).hostname.toLowerCase();
  const [project]=await sql`select p.id from projects p join domains d on d.project_id=p.id
   where lower(d.hostname)=${hostname} and p.status<>'deleting' limit 1`;
  if(!project)throw Object.assign(new Error('REPORT_SITE_NOT_FOUND'),{statusCode:400});
  const id=randomUUID();
  await sql.begin(async tx=>{
   await tx`select pg_advisory_xact_lock(1539869215)`;
   const [{count}]=await tx`select count(*)::int as count from abuse_reports where status in ('new','reviewing')`;
   if(count>=1000)throw Object.assign(new Error('REPORT_CAPACITY_REACHED'),{statusCode:503});
   await tx`insert into abuse_reports(id,project_id,url,category,description,reporter_email)
    values(${id},${project.id},${report.url},${report.category},${report.description},${report.email||null})`;
  });
  reply.code(201);
  return {id};
 });
 app.get('/api/admin/abuse',async(req:any)=>{
  if(req.user.role!=='admin')throw Object.assign(new Error('Admin required'),{statusCode:403});
  return sql`select id,project_id,url,category,description,reporter_email,status,admin_note,created_at,updated_at
   from abuse_reports order by created_at desc limit 200`;
 });
 app.patch('/api/admin/abuse/:id',{bodyLimit:8192},async(req:any)=>{
  if(req.user.role!=='admin')throw Object.assign(new Error('Admin required'),{statusCode:403});
  const id=z.uuid().parse(req.params.id);
  const update=z.object({status,adminNote:z.string().trim().max(2000)}).parse(req.body);
  await sql.begin(async tx=>{
   const [report]=await tx`update abuse_reports set status=${update.status},admin_note=${update.adminNote},updated_at=now()
    where id=${id} returning id`;
   if(!report)throw Object.assign(new Error('Report not found'),{statusCode:404});
   await tx`insert into audit_logs(id,user_id,action) values(${randomUUID()},${req.user.id},${'abuse.'+update.status+':'+id})`;
  });
  return {ok:true};
 });
}
