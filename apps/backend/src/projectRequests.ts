import {readStorageMode} from './storageMode.js';
import {randomUUID} from 'node:crypto';
import type {Sql,TransactionSql} from 'postgres';
import {z} from 'zod';
import {fail} from './authTokens.js';
import {allocateProjectStorage,minimumProjectStorageMb} from './storageQuota.js';
import {assertProjectCapacity,type ProjectCapacityLimits} from './projectCapacity.js';
import {beginCapacityTransaction,occupiedCapacity,ownerOccupancy,physicalReservationFits,requestEvent,requestStatuses,type PhysicalCapacity,type RequestStatus} from './projectRequestCore.js';

export const requestInput=z.object({project_name:z.string().trim().min(1).max(60),type:z.enum(['static','php']),justification:z.string().trim().min(20).max(2000),purpose:z.string().trim().min(10).max(1000),comment:z.string().trim().max(1000).optional()}).strict();
export const reviewInput=z.object({status:z.enum(['waiting','approved','rejected']),comment:z.string().trim().max(1000).optional()}).strict();
export const listInput=z.object({limit:z.coerce.number().int().min(1).max(100).default(50),offset:z.coerce.number().int().min(0).max(10000).default(0),status:z.enum(requestStatuses).optional(),before:z.string().max(240).optional()}).strict();
export type RequestInput=z.infer<typeof requestInput>;
export type ReviewInput=z.infer<typeof reviewInput>;
export type RequestRow={id:string;user_id:string;project_name:string;type:'static'|'php';justification:string;purpose:string;user_comment:string;admin_comment:string;status:RequestStatus;reserved_storage_mb:number;expires_at:Date|null;project_id:string|null;fulfilled_project_id:string|null;created_at:Date;updated_at:Date;username?:string};
export type RequestConfiguration={limits:ProjectCapacityLimits;userStorageMb:number;projectStorageMb:number};

function cursorValue(raw:string|undefined){
 if(!raw)return null;
 try{
  const value=JSON.parse(Buffer.from(raw,'base64url').toString('utf8'));
  const parsed=z.object({at:z.iso.datetime(),id:z.uuid()}).strict().parse(value);
  return {at:new Date(parsed.at),id:parsed.id};
 }catch{throw fail(400,'PROJECT_REQUEST_INVALID');}
}
function nextCursor(row:RequestRow){return Buffer.from(JSON.stringify({at:row.created_at.toISOString(),id:row.id})).toString('base64url');}
async function activeOwner(tx:TransactionSql,ownerId:string){
 const [owner]=await tx<{max_projects:number;available:boolean}[]>`select max_projects,not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${ownerId} for update`;
 if(!owner||!owner.available)throw fail(403,'Konto jest zablokowane albo nie jest dostępne.');
 return owner;
}
async function lockedRequest(tx:TransactionSql,id:string,ownerId?:string){
 const [row]=await tx<RequestRow[]>`select * from project_requests where id=${id} and (${ownerId??null}::uuid is null or user_id=${ownerId??null}::uuid) for update`;
 if(!row)throw fail(404,'PROJECT_REQUEST_NOT_FOUND');
 return row;
}
export function isActiveRequest(status:RequestStatus){return status==='pending'||status==='waiting'||status==='approved';}

export class ProjectRequestStore{
 constructor(readonly connection:Sql,readonly configuration:RequestConfiguration){}
 async create(ownerId:string,input:RequestInput){
  return this.connection.begin(async tx=>{
   await beginCapacityTransaction(tx);await activeOwner(tx,ownerId);
   const [existing]=await tx<RequestRow[]>`select * from project_requests where user_id=${ownerId} and type=${input.type} and status in ('pending','waiting','approved') for update`;
   if(existing){
    if(existing.project_name===input.project_name&&existing.justification===input.justification&&existing.purpose===input.purpose&&existing.user_comment===(input.comment??''))return {request:existing,replayed:true};
    throw fail(409,'PROJECT_REQUEST_CONFLICT');
   }
   const [{count}]=await tx<{count:number}[]>`select count(*)::int as count from project_requests where user_id=${ownerId} and created_at>=now()-interval '24 hours'`;
   if(count>=5)throw fail(429,'PROJECT_REQUEST_DAILY_LIMIT');
   const [row]=await tx<RequestRow[]>`insert into project_requests(id,user_id,project_name,type,justification,purpose,user_comment) values(${randomUUID()},${ownerId},${input.project_name},${input.type},${input.justification},${input.purpose},${input.comment??''}) returning *`;
   await requestEvent(tx,{requestId:row.id,ownerId,status:'pending',actor:'user',unread:false});
   return {request:row,replayed:false};
  });
 }
 async cancel(ownerId:string,id:string){
  return this.connection.begin(async tx=>{
   await beginCapacityTransaction(tx);await activeOwner(tx,ownerId);
   const row=await lockedRequest(tx,id,ownerId);
   if(row.status==='cancelled')return row;
   if(!isActiveRequest(row.status))throw fail(409,'PROJECT_REQUEST_FINAL');
   const [result]=await tx<RequestRow[]>`update project_requests set status='cancelled',updated_at=date_trunc('milliseconds',clock_timestamp()) where id=${id} returning *`;
   await requestEvent(tx,{requestId:id,ownerId,status:'cancelled',actor:'user',unread:false});
   return result;
  });
 }
 async review(actorId:string,id:string,input:ReviewInput,physical:PhysicalCapacity|null){
  return this.connection.begin(async tx=>{
   await beginCapacityTransaction(tx);
   const [reference]=await tx<{user_id:string}[]>`select user_id from project_requests where id=${id}`;
   if(!reference)throw fail(404,'PROJECT_REQUEST_NOT_FOUND');
   const [owner]=await tx<{max_projects:number;available:boolean}[]>`select max_projects,not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${reference.user_id} for update`;
   const row=await lockedRequest(tx,id);
   if(!isActiveRequest(row.status))throw fail(409,'PROJECT_REQUEST_FINAL');
   let target:RequestStatus=input.status,reserved=0,reason:string|undefined;
   if(input.status==='approved'&&row.status==='approved'){
    // Retry must not extend or duplicate a time-limited reservation.
    if(row.admin_comment===(input.comment??''))return {request:row};
    reserved=row.reserved_storage_mb;
   }else if(input.status==='approved'){
    const occupied=await occupiedCapacity(tx,id),account=await ownerOccupancy(tx,row.user_id,id);
    try{assertProjectCapacity(occupied,this.configuration.limits,row.type);}catch{reason='Brak wolnego miejsca w limicie platformy.';}
    if(!owner?.available)reason='Konto użytkownika nie jest dostępne.';
    else if(account.count>=owner.max_projects)reason='Osiągnięto indywidualny limit projektów konta.';
    else reserved=readStorageMode()==='account'?this.configuration.userStorageMb:allocateProjectStorage({quotaMb:this.configuration.userStorageMb,projectCapMb:this.configuration.projectStorageMb,maxProjects:owner.max_projects,projectCount:account.count,allocatedMb:account.allocated});
    if(reserved<minimumProjectStorageMb&&!reason)reason='Brak wolnego miejsca w kwocie dysku konta.';
    if(!reason&&!physicalReservationFits(physical,occupied.project_storage_mb,occupied.reserved_storage_mb,readStorageMode()==='account'&&(account.count>0||physical?.backedAccounts?.has(row.user_id))?0:reserved))reason='Nie potwierdzono bezpiecznego budżetu dysku serwera. Wniosek pozostaje w kolejce.';
    if(reason){target='waiting';reserved=0;}
   }
   if(target===row.status&&row.admin_comment===(input.comment??''))return {request:row,...(reason?{capacity_reason:reason}:{})};
   const [result]=await tx<RequestRow[]>`update project_requests set status=${target},admin_comment=${input.comment??''},reviewed_by=${actorId},reserved_storage_mb=${reserved},expires_at=case when ${target}='approved' then coalesce(case when status='approved' then expires_at end,now()+interval '24 hours') else null end,updated_at=date_trunc('milliseconds',clock_timestamp()) where id=${id} returning *`;
   await requestEvent(tx,{requestId:id,ownerId:row.user_id,status:target,actor:'admin',actorId,comment:reason??input.comment??''});
   return {request:result,...(reason?{capacity_reason:reason}:{})};
  });
 }
 async list(ownerId:string|null,query:z.infer<typeof listInput>){
  const before=cursorValue(query.before);
  return this.connection.begin(async tx=>{
   await beginCapacityTransaction(tx);
   const [{total}]=await tx<{total:number}[]>`select count(*)::int as total from project_requests where (${ownerId}::uuid is null or user_id=${ownerId}::uuid) and (${query.status??null}::text is null or status=${query.status??null})`;
   const rows=await tx<RequestRow[]>`select r.*,u.username from project_requests r join users u on u.id=r.user_id where (${ownerId}::uuid is null or r.user_id=${ownerId}::uuid) and (${query.status??null}::text is null or r.status=${query.status??null}) and (${before?.id??null}::uuid is null or (r.created_at,r.id)<(${before?.at??null}::timestamptz,${before?.id??null}::uuid)) order by r.created_at desc,r.id desc limit ${query.limit} offset ${before?0:query.offset}`;
   const ids=rows.map(r=>r.id);
   const events=ids.length?await tx<{id:string;request_id:string;status:RequestStatus;actor:string;comment:string;created_at:Date;position:number}[]>`select id,request_id,status,actor,comment,created_at,position::int from (select *,row_number() over(partition by request_id order by created_at desc,id desc) as position from project_request_events where request_id=any(${ids}::uuid[])) history where position<=51 order by created_at,id`:[];
   const requests=rows.map(row=>({...row,history:events.filter(e=>e.request_id===row.id&&e.position<=50).map(({position,request_id,...event})=>event),history_truncated:events.some(e=>e.request_id===row.id&&e.position>50)}));
   const notifications=ownerId?await tx`select id,request_id,status,comment,created_at from project_request_events where user_id=${ownerId} and read_at is null order by created_at desc,id desc limit 50`:undefined;
   return {requests,total,next_cursor:rows.length===query.limit?nextCursor(rows[rows.length-1]):null,...(notifications?{notifications}:{})};
  });
 }
 async readNotifications(ownerId:string,ids:string[]){
  await this.connection`update project_request_events set read_at=now() where user_id=${ownerId} and id=any(${ids}::uuid[]) and read_at is null`;
 }
 /** Caller MUST first confirm Docker removal and storage discard succeeded. */
 async finalizeFailedProvision(projectId:string,physical:PhysicalCapacity|null){
  await this.connection.begin(async tx=>{
   await beginCapacityTransaction(tx);
   const [reference]=await tx<{user_id:string}[]>`select user_id from projects where id=${projectId}`;
   if(!reference)return; // A prior finalization already committed.
   const [owner]=await tx<{max_projects:number;available:boolean}[]>`select max_projects,not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${reference.user_id} for update`;
   const [project]=await tx<{status:string}[]>`select status from projects where id=${projectId} for update`;
   if(!project)return;
   if(!['creating','provision_failed'].includes(project.status))throw fail(409,'PROJECT_REQUEST_LIMIT_CHANGED');
   const [row]=await tx<(RequestRow&{live:boolean})[]>`select *,expires_at>now() as live from project_requests where user_id=${reference.user_id} and status='fulfilled' and fulfilled_project_id=${projectId} for update`;
   await tx`delete from projects where id=${projectId}`;
   if(!row)return;
   let target:RequestStatus='approved',comment='Tworzenie projektu nie powiodło się. Pierwotna rezerwacja została przywrócona.';
   const [newer]=await tx`select id from project_requests where user_id=${row.user_id} and type=${row.type} and status in ('pending','waiting','approved') and id<>${row.id}`;
   if(!row.live||newer){target='expired';comment=newer?'Pierwotna rezerwacja została zamknięta, ponieważ istnieje nowszy aktywny wniosek.':'Pierwotna rezerwacja wygasła podczas tworzenia projektu.';}
   else {
    const occupied=await occupiedCapacity(tx),account=await ownerOccupancy(tx,row.user_id);
    let fits=Boolean(owner?.available)&&account.count<(owner?.max_projects??0);
    try{assertProjectCapacity(occupied,this.configuration.limits,row.type);}catch{fits=false;}
    const available=owner?(readStorageMode()==='account'?this.configuration.userStorageMb:allocateProjectStorage({quotaMb:this.configuration.userStorageMb,projectCapMb:this.configuration.projectStorageMb,maxProjects:owner.max_projects,projectCount:account.count,allocatedMb:account.allocated})):0;
    if(available<row.reserved_storage_mb||!physicalReservationFits(physical,occupied.project_storage_mb,occupied.reserved_storage_mb,readStorageMode()==='account'&&(account.count>0||physical?.backedAccounts?.has(row.user_id))?0:row.reserved_storage_mb))fits=false;
    if(!fits){target='waiting';comment='Tworzenie projektu nie powiodło się. Zmieniły się limity lub budżet dysku; administrator musi ponownie rozpatrzyć wniosek.';}
   }
   await tx`update project_requests set status=${target},reserved_storage_mb=case when ${target}='approved' then reserved_storage_mb else 0 end,expires_at=case when ${target}='waiting' then null else expires_at end,updated_at=date_trunc('milliseconds',clock_timestamp()) where id=${row.id}`;
   await requestEvent(tx,{requestId:row.id,ownerId:row.user_id,status:target,actor:'system',comment});
  });
 }
}
