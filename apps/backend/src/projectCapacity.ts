import type {Sql} from 'postgres';
import {randomUUID} from 'node:crypto';
import {allocateProjectStorage,minimumProjectStorageMb} from './storageQuota.js';
import {fail} from './authTokens.js';
import {readStorageMode} from './storageMode.js';
import {beginCapacityTransaction,occupiedCapacity,ownerOccupancy,requestEvent} from './projectRequestCore.js';

// All application paths reserving a new project must use this transaction lock.
// A creating row is the reservation; it remains counted until actual deletion.

export const projectTypeCapacityMessage='Osiągnięto limit projektów tego typu. Możesz złożyć wniosek o dodatkowe miejsce. Administrator rozpatrzy Twoją prośbę.';
export type ProjectCapacityLimits={total:number;static:number;php:number};
export type ProjectCapacityCounts={total:number;static:number;php:number};
export type ProjectRuntime='static'|'php';
export type ProjectReservationInput={ownerId:string;name:string;slug:string;runtime:ProjectRuntime;executionMode:string;memoryMb:number;userStorageMb:number;projectStorageMb:number;capacityRequestId?:string};
export type ReservedProject={id:string;user_id:string;name:string;slug:string;runtime:ProjectRuntime;execution_mode:string;status:string;memory_mb:number;storage_mb:number;capacity_request_id?:string;reservation_replay?:boolean};

export function projectCapacityAvailability(counts:ProjectCapacityCounts,limits:ProjectCapacityLimits){
 const totalAvailable=Math.max(0,limits.total-counts.total);
 return {total:{used:counts.total,limit:limits.total,available:totalAvailable},static:{used:counts.static,limit:limits.static,available:Math.min(totalAvailable,Math.max(0,limits.static-counts.static))},php:{used:counts.php,limit:limits.php,available:Math.min(totalAvailable,Math.max(0,limits.php-counts.php))}};
}
export function assertProjectCapacity(counts:ProjectCapacityCounts,limits:ProjectCapacityLimits,runtime:ProjectRuntime){
 if(counts[runtime]>=limits[runtime])throw Object.assign(fail(409,projectTypeCapacityMessage),{code:'PROJECT_TYPE_CAPACITY_REACHED'});
 if(counts.total>=limits.total)throw Object.assign(fail(409,'Osiągnięto globalny limit projektów. Nowy projekt można utworzyć po zwolnieniu miejsca.'),{code:'PROJECT_TOTAL_CAPACITY_REACHED'});
}
export async function readProjectCapacity(connection:Sql,limits:ProjectCapacityLimits){
 const counts=await occupiedCapacity(connection),available=projectCapacityAvailability(counts,limits);
 return {total:{...available.total,used:counts.project_total,reserved:counts.reserved_total},static:{...available.static,used:counts.project_static,reserved:counts.reserved_static},php:{...available.php,used:counts.project_php,reserved:counts.reserved_php}};
}

/** Reserve quota and create the row atomically, before any storage/Docker work.
 * This function is not a provisioning transaction: rollback deletes the row
 * only after cleanup confirms all resources are gone. No network calls may be
 * added inside this transaction. Existing over-limit projects are preserved.
 */
export async function reserveProject(connection:Sql,input:ProjectReservationInput,limits:ProjectCapacityLimits):Promise<ReservedProject>{
 return connection.begin(async tx=>{
  await beginCapacityTransaction(tx);
  const [owner]=await tx<{max_projects:number;available:boolean}[]>`select max_projects,not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${input.ownerId} for update`;
  if(!owner||!owner.available)throw fail(403,'Konto jest zablokowane albo nie jest dostępne.');
  let approved:{id:string;status:string;type:string;project_name:string;reserved_storage_mb:number;fulfilled_project_id:string|null}|undefined;
  if(input.capacityRequestId){
   [approved]=await tx<{id:string;status:string;type:string;project_name:string;reserved_storage_mb:number;fulfilled_project_id:string|null}[]>`select id,status,type,project_name,reserved_storage_mb,fulfilled_project_id from project_requests where id=${input.capacityRequestId} and user_id=${input.ownerId} for update`;
   if(!approved)throw fail(404,'PROJECT_REQUEST_NOT_FOUND');
   if(approved.status==='fulfilled'){
    const [existing]=await tx<ReservedProject[]>`select * from projects where id=${approved.fulfilled_project_id} and user_id=${input.ownerId}`;
    if(existing&&existing.slug===input.slug&&existing.runtime===input.runtime&&existing.execution_mode===input.executionMode&&existing.name===input.name)return {...existing,capacity_request_id:approved.id,reservation_replay:true};
    throw fail(409,'PROJECT_REQUEST_MISMATCH');
   }
   if(approved.status!=='approved')throw fail(409,'PROJECT_REQUEST_NOT_APPROVED');
   if(approved.type!==input.runtime||approved.project_name!==input.name)throw fail(409,'PROJECT_REQUEST_MISMATCH');
  }
  const counts=await occupiedCapacity(tx,approved?.id??null);
  assertProjectCapacity(counts,limits,input.runtime);
  const {count,allocated}=await ownerOccupancy(tx,input.ownerId,approved?.id??null);
  if(count>=owner.max_projects)throw fail(409,approved?'PROJECT_REQUEST_LIMIT_CHANGED':'Project quota reached');
  const calculated=readStorageMode()==='account'?input.userStorageMb:allocateProjectStorage({quotaMb:input.userStorageMb,projectCapMb:input.projectStorageMb,maxProjects:owner.max_projects,projectCount:count,allocatedMb:allocated});
  if(calculated<minimumProjectStorageMb)throw fail(409,approved?'PROJECT_REQUEST_LIMIT_CHANGED':'Account storage quota reached');
  if(approved&&calculated<approved.reserved_storage_mb)throw fail(409,'PROJECT_REQUEST_LIMIT_CHANGED');
  const storageMb=approved?.reserved_storage_mb??calculated;
  const p:ReservedProject={id:randomUUID(),user_id:input.ownerId,name:input.name,slug:input.slug,runtime:input.runtime,execution_mode:input.executionMode,status:'creating',memory_mb:input.memoryMb,storage_mb:storageMb};
  await tx`insert into projects(id,user_id,name,slug,runtime,execution_mode,status,memory_mb,storage_mb) values(${p.id},${p.user_id},${p.name},${p.slug},${p.runtime},${p.execution_mode},${p.status},${p.memory_mb},${p.storage_mb})`;
  if(approved){
   await tx`update project_requests set status='fulfilled',project_id=${p.id},fulfilled_project_id=${p.id},updated_at=date_trunc('milliseconds',clock_timestamp()) where id=${approved.id}`;
   await requestEvent(tx,{requestId:approved.id,ownerId:input.ownerId,status:'fulfilled',actor:'user',unread:false});
   p.capacity_request_id=approved.id;
  }
  return p;
 });
}
