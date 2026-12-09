import type {Sql,TransactionSql} from 'postgres';
import {randomUUID} from 'node:crypto';
import {readStorageMode} from './storageMode.js';

export const projectCapacityLock=1539869220;
export const requestStatuses=['pending','waiting','approved','rejected','cancelled','expired','fulfilled'] as const;
export type RequestStatus=typeof requestStatuses[number];
export const activeRequestStatuses=['pending','waiting','approved'] as const;
export const approvedRequestLifetimeHours=24;
export type CapacityConnection=Sql|TransactionSql;
export type PhysicalCapacity={observedAt:number;diskFree:number;diskReserve:number;activeReserved:number;activeLimit:number;backedAccounts?:ReadonlySet<string>};

export function physicalCapacitySnapshot(raw:unknown,now=Date.now()):PhysicalCapacity|null{
 if(!raw||typeof raw!=='object')return null;
 const input=raw as Record<string,unknown>;
 const names=['disk_free','disk_free_reserve','active_storage_reserved','active_storage_limit'] as const;
 if(names.some(k=>!Number.isSafeInteger(input[k])||Number(input[k])<0)||Number(input.active_storage_limit)<1)return null;
 const accounts=input.account_pool_ids;
 if(accounts!==undefined&&(!Array.isArray(accounts)||accounts.length>10000||accounts.some(x=>typeof x!=='string'||!/^([0-9a-f]{8}-)([0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x))||new Set(accounts).size!==accounts.length))return null;
 return {backedAccounts:new Set(accounts as string[]|undefined),observedAt:now,diskFree:Number(input.disk_free),diskReserve:Number(input.disk_free_reserve),activeReserved:Number(input.active_storage_reserved),activeLimit:Number(input.active_storage_limit)};
}
export function physicalReservationFits(snapshot:PhysicalCapacity|null,projectMb:number,reservedMb:number,candidateMb:number,now=Date.now()){
 if(!snapshot||now<snapshot.observedAt||now-snapshot.observedAt>5000)return false;
 if([projectMb,reservedMb,candidateMb].some(x=>!Number.isSafeInteger(x)||x<0))return false;
 const allocated=projectMb*1024*1024,reserved=(reservedMb+candidateMb)*1024*1024;
 if(!Number.isSafeInteger(allocated+reserved))return false;
 const unbacked=Math.max(0,allocated-snapshot.activeReserved);
 return Math.max(allocated,snapshot.activeReserved)+reserved<=snapshot.activeLimit
  &&reserved+unbacked<=Math.max(0,snapshot.diskFree-snapshot.diskReserve);
}
export async function beginCapacityTransaction(tx:TransactionSql){
 await tx`set local lock_timeout='3s'`;
 await tx`set local statement_timeout='5s'`;
 await tx`select pg_advisory_xact_lock(${projectCapacityLock})`;
 await expireProjectRequests(tx);
}
export async function requestEvent(tx:TransactionSql,input:{requestId:string;ownerId:string;status:RequestStatus;actor:'user'|'admin'|'system';actorId?:string;comment?:string;unread?:boolean}){
 await tx`insert into project_request_events(id,request_id,user_id,status,actor,comment,read_at) values(${randomUUID()},${input.requestId},${input.ownerId},${input.status},${input.actor},${input.comment??''},${input.unread===false?new Date():null})`;
 await tx`insert into audit_logs(id,user_id,action) values(${randomUUID()},${input.actorId??(input.actor==='system'?null:input.ownerId)},${'project.request.'+input.status+':'+input.requestId})`;
}
export async function expireProjectRequests(tx:TransactionSql){
 const expired=await tx<{id:string;user_id:string}[]>`update project_requests set status='expired',updated_at=date_trunc('milliseconds',clock_timestamp()) where status='approved' and expires_at<=now() returning id,user_id`;
 for(const row of expired)await requestEvent(tx,{requestId:row.id,ownerId:row.user_id,status:'expired',actor:'system',comment:'Rezerwacja miejsca wygasła.'});
}
export async function occupiedCapacity(tx:CapacityConnection,excludeRequest:string|null=null){
 const shared=readStorageMode()==='account';
 const [counts]=await tx<{total:number;static:number;php:number;project_storage_mb:number;reserved_storage_mb:number;project_total:number;project_static:number;project_php:number;reserved_total:number;reserved_static:number;reserved_php:number}[]>`
 with p as(select count(*)::int as total,count(*) filter(where runtime='static')::int as static,count(*) filter(where runtime='php')::int as php,coalesce((select sum(s.bytes) from (select case when ${shared} then max(storage_mb) else sum(storage_mb) end as bytes from projects group by user_id) s),0)::int as storage from projects),
 r as(select count(*)::int as total,count(*) filter(where type='static')::int as static,count(*) filter(where type='php')::int as php,coalesce((select sum(s.bytes) from (select case when ${shared} then max(x.reserved_storage_mb) else sum(x.reserved_storage_mb) end as bytes from project_requests x where x.status='approved' and x.expires_at>now() and (${excludeRequest}::uuid is null or x.id<>${excludeRequest}::uuid) and (not ${shared} or not exists(select 1 from projects p where p.user_id=x.user_id)) group by x.user_id) s),0)::int as storage from project_requests where status='approved' and expires_at>now() and (${excludeRequest}::uuid is null or id<>${excludeRequest}::uuid))
 select p.total+r.total as total,p.static+r.static as static,p.php+r.php as php,p.storage as project_storage_mb,r.storage as reserved_storage_mb,
 p.total as project_total,p.static as project_static,p.php as project_php,r.total as reserved_total,r.static as reserved_static,r.php as reserved_php from p cross join r`;
 return counts;
}
export async function ownerOccupancy(tx:CapacityConnection,owner:string,excludeRequest:string|null=null){
 const [result]=await tx<{count:number;allocated:number}[]>`select
 (select count(*) from projects where user_id=${owner})::int+count(*)::int as count,
 (select coalesce(sum(storage_mb),0)::int from projects where user_id=${owner})+coalesce(sum(reserved_storage_mb),0)::int as allocated
 from project_requests where user_id=${owner} and status='approved' and expires_at>now() and (${excludeRequest}::uuid is null or id<>${excludeRequest}::uuid)`;
 return result;
}
