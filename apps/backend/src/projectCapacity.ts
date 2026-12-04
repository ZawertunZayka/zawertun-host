import type {Sql} from 'postgres';
import {randomUUID} from 'node:crypto';
import {allocateProjectStorage,minimumProjectStorageMb} from './storageQuota.js';
import {fail} from './authTokens.js';

// All application paths reserving a new project must use this transaction lock.
// A creating row is the reservation; it remains counted until actual deletion.
const projectCapacityLock=1539869220;
export const projectTypeCapacityMessage='Osiągnięto limit projektów tego typu. Możesz złożyć wniosek o dodatkowe miejsce. Administrator rozpatrzy Twoją prośbę.';
export type ProjectCapacityLimits={total:number;static:number;php:number};
export type ProjectCapacityCounts={total:number;static:number;php:number};
export type ProjectRuntime='static'|'php';
export type ProjectReservationInput={ownerId:string;name:string;slug:string;runtime:ProjectRuntime;executionMode:string;memoryMb:number;userStorageMb:number;projectStorageMb:number};
export type ReservedProject={id:string;user_id:string;name:string;slug:string;runtime:ProjectRuntime;execution_mode:string;status:string;memory_mb:number;storage_mb:number};

export function projectCapacityAvailability(counts:ProjectCapacityCounts,limits:ProjectCapacityLimits){
 const totalAvailable=Math.max(0,limits.total-counts.total);
 return {total:{used:counts.total,limit:limits.total,available:totalAvailable},static:{used:counts.static,limit:limits.static,available:Math.min(totalAvailable,Math.max(0,limits.static-counts.static))},php:{used:counts.php,limit:limits.php,available:Math.min(totalAvailable,Math.max(0,limits.php-counts.php))}};
}
export function assertProjectCapacity(counts:ProjectCapacityCounts,limits:ProjectCapacityLimits,runtime:ProjectRuntime){
 if(counts[runtime]>=limits[runtime])throw Object.assign(fail(409,projectTypeCapacityMessage),{code:'PROJECT_TYPE_CAPACITY_REACHED'});
 if(counts.total>=limits.total)throw Object.assign(fail(409,'Osiągnięto globalny limit projektów. Nowy projekt można utworzyć po zwolnieniu miejsca.'),{code:'PROJECT_TOTAL_CAPACITY_REACHED'});
}
export async function readProjectCapacity(connection:Sql,limits:ProjectCapacityLimits){
 const [counts]=await connection<ProjectCapacityCounts[]>`select count(*)::int as total,count(*) filter(where runtime='static')::int as static,count(*) filter(where runtime='php')::int as php from projects`;
 return projectCapacityAvailability(counts,limits);
}

/** Reserve quota and create the row atomically, before any storage/Docker work.
 * This function is not a provisioning transaction: rollback deletes the row
 * only after cleanup confirms all resources are gone. No network calls may be
 * added inside this transaction. Existing over-limit projects are preserved.
 */
export async function reserveProject(connection:Sql,input:ProjectReservationInput,limits:ProjectCapacityLimits):Promise<ReservedProject>{
 return connection.begin(async tx=>{
  await tx`set local lock_timeout='3s'`;
  await tx`set local statement_timeout='5s'`;
  await tx`select pg_advisory_xact_lock(${projectCapacityLock})`;
  const [owner]=await tx<{max_projects:number;available:boolean}[]>`select max_projects,not disabled and (not banned or (banned_until is not null and banned_until<=now())) as available from users where id=${input.ownerId} for update`;
  if(!owner||!owner.available)throw fail(403,'Konto jest zablokowane albo nie jest dostępne.');
  const [counts]=await tx<ProjectCapacityCounts[]>`select count(*)::int as total,count(*) filter(where runtime='static')::int as static,count(*) filter(where runtime='php')::int as php from projects`;
  assertProjectCapacity(counts,limits,input.runtime);
  const [{count,allocated}]=await tx<{count:number;allocated:number}[]>`select count(*)::int as count,coalesce(sum(storage_mb),0)::int as allocated from projects where user_id=${input.ownerId}`;
  if(count>=owner.max_projects)throw fail(409,'Project quota reached');
  const storageMb=allocateProjectStorage({quotaMb:input.userStorageMb,projectCapMb:input.projectStorageMb,maxProjects:owner.max_projects,projectCount:count,allocatedMb:allocated});
  if(storageMb<minimumProjectStorageMb)throw fail(409,'Account storage quota reached');
  const p:ReservedProject={id:randomUUID(),user_id:input.ownerId,name:input.name,slug:input.slug,runtime:input.runtime,execution_mode:input.executionMode,status:'creating',memory_mb:input.memoryMb,storage_mb:storageMb};
  await tx`insert into projects(id,user_id,name,slug,runtime,execution_mode,status,memory_mb,storage_mb) values(${p.id},${p.user_id},${p.name},${p.slug},${p.runtime},${p.execution_mode},${p.status},${p.memory_mb},${p.storage_mb})`;
  return p;
 });
}
