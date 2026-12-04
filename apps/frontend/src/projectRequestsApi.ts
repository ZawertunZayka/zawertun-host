import {api} from './api';

export type ProjectType='static'|'php';
export type RequestStatus='pending'|'waiting'|'approved'|'rejected'|'cancelled'|'expired'|'fulfilled';
export type RequestEvent={id:string;status:RequestStatus;comment:string|null;actor:'user'|'admin'|'system';created_at:string};
export type ProjectRequest={id:string;user_id:string;username?:string;project_name:string;type:ProjectType;justification:string;purpose:string;user_comment:string|null;admin_comment:string|null;status:RequestStatus;reserved_storage_mb:number;expires_at:string|null;created_at:string;updated_at:string;project_id:string|null;history:RequestEvent[];history_truncated?:boolean};
export type RequestNotification={id:string;request_id:string;status:RequestStatus;comment:string|null;created_at:string};
export type RequestPage={requests:ProjectRequest[];total:number;next_cursor?:string|null;notifications?:RequestNotification[]};
export type CapacitySlot={used:number;limit:number;available:number};
export type ProjectCapacity={total:CapacitySlot;static:CapacitySlot;php:CapacitySlot};
export const REQUEST_LIMIT_MESSAGE='Osiągnięto limit projektów tego typu. Możesz złożyć wniosek o dodatkowe miejsce. Administrator rozpatrzy Twoją prośbę.';
export const STATUS_LABELS:Record<RequestStatus,string>={pending:'Oczekuje na ocenę',waiting:'W kolejce',approved:'Miejsce zarezerwowane',rejected:'Odrzucony',cancelled:'Anulowany',expired:'Rezerwacja wygasła',fulfilled:'Projekt utworzony'};
export const TYPE_LABELS:Record<ProjectType,string>={static:'HTML/CSS/JS',php:'PHP'};
export const ACTIVE_STATUSES:RequestStatus[]=['pending','waiting','approved'];
export function requestDate(value:string|null|undefined){if(!value)return '—';const date=new Date(value);return Number.isNaN(date.getTime())?'—':date.toLocaleString('pl-PL');}
export function approvedRequest(request:ProjectRequest){return request.status==='approved'&&Boolean(request.expires_at)&&new Date(request.expires_at!).getTime()>Date.now();}
function optionalText(value:unknown){return value===null||value===undefined||typeof value==='string'}
function validRequest(value:any):value is ProjectRequest {
 return Boolean(value&&typeof value==='object'&&typeof value.id==='string'&&typeof value.project_name==='string'
  &&(value.type==='static'||value.type==='php')&&Object.hasOwn(STATUS_LABELS,value.status)
  &&typeof value.justification==='string'&&typeof value.purpose==='string'&&typeof value.created_at==='string'
  &&optionalText(value.username)&&optionalText(value.user_comment)&&optionalText(value.admin_comment)&&optionalText(value.project_id)&&optionalText(value.expires_at)
  &&Number.isFinite(value.reserved_storage_mb)&&value.reserved_storage_mb>=0
  &&Array.isArray(value.history)&&value.history.every((event:any)=>event&&typeof event.id==='string'&&Object.hasOwn(STATUS_LABELS,event.status)&&optionalText(event.comment)&&['user','admin','system'].includes(event.actor)));
}
export async function requestPage(admin=false,{status='',offset=0,limit=25,before}:{status?:string;offset?:number;limit?:number;before?:string}={}):Promise<RequestPage>{
 const query=new URLSearchParams({limit:String(limit),offset:String(offset)});if(status)query.set('status',status);if(before){query.delete('offset');query.set('before',before)}
 const result=await api(`${admin?'/admin':''}/project-requests?${query}`);
 if(!Array.isArray(result.requests)||!result.requests.every(validRequest)||!Number.isInteger(result.total)||result.total<0
  ||(result.next_cursor!==undefined&&result.next_cursor!==null&&typeof result.next_cursor!=='string')
  ||(result.notifications!==undefined&&(!Array.isArray(result.notifications)||!result.notifications.every((item:any)=>item&&typeof item.id==='string'&&Object.hasOwn(STATUS_LABELS,item.status)&&optionalText(item.comment)))))throw Object.assign(new Error('Invalid response'),{code:'INVALID_RESPONSE'});
 return result;
}
export async function projectCapacity():Promise<ProjectCapacity>{
 const result=await api('/capacity');
 for(const key of ['total','static','php'])if(!result[key]||!['used','limit','available'].every(field=>Number.isFinite(result[key][field])&&result[key][field]>=0))throw Object.assign(new Error('Invalid response'),{code:'INVALID_RESPONSE'});
 return result;
}
