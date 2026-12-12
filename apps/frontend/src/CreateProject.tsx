import React,{useEffect,useState,type FormEvent} from 'react';
import {allocateProjectStorage} from '../../backend/src/storageQuota';
import {api,humanError} from './api';
import {Modal,formatBytes} from './ui';
import {defaultExecutionMode} from './projectMode';
import {accountStorage,sharedProjectAdmission,type AccountStorage} from './accountStorage';
import {REQUEST_LIMIT_MESSAGE,TYPE_LABELS,approvedRequest,projectCapacity,requestDate,requestPage,type ProjectCapacity,type ProjectRequest,type ProjectType} from './projectRequestsApi';

type Props={open:boolean;close:()=>void;busy:boolean;run:(operation:()=>Promise<unknown>,success?:string)=>Promise<unknown>;go:(path:string)=>void;user:any;items:any[]};
export default function CreateProject({open,close,busy,run,go,user,items}:Props){
 const shared=user.storage_mode==='account';
 const [disk,setDisk]=useState<AccountStorage|null>(null),[diskLoading,setDiskLoading]=useState(shared),[diskError,setDiskError]=useState('');
 const [runtime,setRuntime]=useState<ProjectType>(()=>new URLSearchParams(location.search).get('type')==='php'?'php':'static'),[name,setName]=useState(''),[selectedId,setSelectedId]=useState(()=>new URLSearchParams(location.search).get('request')??''),[capacity,setCapacity]=useState<ProjectCapacity|null>(null),[reservations,setReservations]=useState<ProjectRequest[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState(''),[loadError,setLoadError]=useState(''),[requestError,setRequestError]=useState(''),[revision,setRevision]=useState(0),[submitting,setSubmitting]=useState(false);
 useEffect(()=>{if(!open)return;let active=true;setLoading(true);setLoadError('');setRequestError('');
  if(shared){setDisk(null);setDiskLoading(true);setDiskError('');api('/account/storage').then(value=>{if(active)setDisk(accountStorage(value))}).catch(cause=>{if(active)setDiskError(humanError(cause))}).finally(()=>{if(active)setDiskLoading(false)});}
  projectCapacity().then(value=>{if(active)setCapacity(value)}).catch(cause=>{if(active){setCapacity(null);setLoadError(humanError(cause))}}).finally(()=>{if(active)setLoading(false)});
  requestPage(false,{status:'approved',limit:100}).then(value=>{if(!active)return;setReservations(value.requests);const request=value.requests.find(item=>item.id===selectedId&&approvedRequest(item));if(request){setRuntime(request.type);setName(request.project_name)}}).catch(cause=>{if(active)setRequestError(humanError(cause))});
  return()=>{active=false};
 },[open,revision,shared]);
 useEffect(()=>{const future=reservations.map(item=>new Date(item.expires_at??'').getTime()).filter(time=>time>Date.now());if(!future.length)return;const timer=setTimeout(()=>setReservations(items=>[...items]),Math.min(...future)-Date.now()+50);return()=>clearTimeout(timer)},[reservations]);
 const approved=reservations.filter(approvedRequest),selected=approved.find(item=>item.id===selectedId),invalidSelection=Boolean(selectedId)&&!selected;
 const ownItems=items.filter(item=>item.is_owner!==false),otherReservations=approved.filter(item=>item.id!==selectedId),allocated=ownItems.reduce((sum,item)=>sum+(item.storage_mb||0),0)+otherReservations.reduce((sum,item)=>sum+item.reserved_storage_mb,0);
 const availableAllocation=allocateProjectStorage({quotaMb:user.storage_quota_mb,projectCapMb:user.project_storage_cap_mb,maxProjects:user.max_projects,projectCount:ownItems.length+otherReservations.length,allocatedMb:allocated});
 const storageMb=selected?selected.reserved_storage_mb:availableAllocation;
 const projectCount=ownItems.length+otherReservations.length;
 const accountBlocked=shared?!sharedProjectAdmission(disk,projectCount,user.max_projects):availableAllocation<64||Boolean(selected&&(projectCount>=user.max_projects||allocated+selected.reserved_storage_mb>user.storage_quota_mb||selected.reserved_storage_mb>user.project_storage_cap_mb));
 const typeFull=capacity?capacity[runtime].available<1||capacity.total.available<1:false,blockedByCapacity=typeFull&&!selected,pending=busy||submitting;
 function chooseReservation(id:string){setSelectedId(id);const item=approved.find(item=>item.id===id);if(item){setRuntime(item.type);setName(item.project_name)}}
 async function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();if(pending||loading||!capacity||blockedByCapacity||accountBlocked||invalidSelection)return;const data=Object.fromEntries(new FormData(event.currentTarget));setSubmitting(true);setError('');try{await run(async()=>{try{const project=await api('/projects','POST',data);close();go('/projects/'+project.id)}catch(cause){setError(humanError(cause));setRevision(value=>value+1);throw cause}},'Projekt został utworzony.')}finally{setSubmitting(false)}}
 function requestPlace(){close();go(`/requests?create=1&type=${runtime}`)}
 return open&&<Modal title="Nowy projekt" onClose={()=>{if(!pending)close()}}><form onSubmit={submit}>
  <div className="capacity-availability" aria-label="Dostępność miejsc">{loading?<p role="status">Sprawdzanie dostępności miejsc…</p>:capacity?(['static','php'] as const).map(type=><div key={type}><strong>{TYPE_LABELS[type]}</strong><span>{capacity[type].available} wolnych z {capacity[type].limit}</span><small>{capacity[type].used} zajętych lub zarezerwowanych</small></div>):<p role="alert">Nie udało się sprawdzić dostępności miejsc.</p>}</div>
  {!capacity&&!loading&&<button type="button" onClick={()=>setRevision(value=>value+1)}>Sprawdź dostępność ponownie</button>}
  {(approved.length>0||selectedId)&&<label>Rezerwacja miejsca<select value={selectedId} onChange={event=>chooseReservation(event.target.value)}><option value="">Bez rezerwacji — zwykłe utworzenie</option>{invalidSelection&&<option value={selectedId} disabled>Wybrana rezerwacja jest niedostępna</option>}{approved.map(item=><option key={item.id} value={item.id}>{item.project_name} · {TYPE_LABELS[item.type]}</option>)}</select></label>}
  {selected&&<p className="resource-note">Korzystasz z własnej rezerwacji do {requestDate(selected.expires_at)}. Ostateczne limity sprawdzi serwer.</p>}
  {invalidSelection&&<p role="alert" className="error">Wybrana rezerwacja wygasła albo jest niedostępna. Wybierz inną lub utworzenie bez rezerwacji.</p>}
  {requestError&&<p role="alert" className="error">Nie udało się pobrać rezerwacji. {requestError} <button type="button" onClick={()=>setRevision(value=>value+1)}>Odśwież</button></p>}
  <label>Nazwa<input name="name" required maxLength={60} value={name} onChange={event=>setName(event.target.value)} readOnly={Boolean(selected)} autoFocus/></label>
  <label>Adres projektu<div className="domain-preview"><input name="slug" required pattern="[a-z][a-z0-9-]{1,30}[a-z0-9]" placeholder="moj-projekt"/><span>.zawertun.com</span></div><small>3–32 znaki: małe litery, cyfry i łącznik. Wulgaryzmy, obelgi i nazwiska polityków są blokowane.</small></label>
  <label>Typ strony<select name="runtime" value={runtime} onChange={event=>{setRuntime(event.target.value as ProjectType);setSelectedId('')}} disabled={Boolean(selected)}><option value="static">Statyczna strona HTML / CSS / JS</option><option value="php">PHP 8.3</option></select></label>
  {selected&&<input type="hidden" name="runtime" value={runtime}/>}<input type="hidden" name="execution_mode" value={defaultExecutionMode(runtime)}/>{selected&&<input type="hidden" name="capacity_request_id" value={selected.id}/>}
  <label>Sposób uruchamiania<input value={runtime==='php'?'Kontener Docker · izolowane PHP':'Hosting statyczny · bez kontenera'} readOnly/></label>
  <div className="resource-note">{runtime==='php'?'Projekt działa w osobnym kontenerze Docker.':'Lekki hosting statyczny nie uruchamia kontenera i pozwala oszczędzać zasoby serwera.'} {shared?(diskLoading?'Sprawdzanie wspólnego dysku konta…':disk?`Wspólny dysk wszystkich projektów: ${formatBytes(disk.used)} z ${formatBytes(disk.total)}. Wolne: ${formatBytes(disk.available)}. Miejsce nie jest dzielone po równo ani rezerwowane osobno dla każdego projektu.`:'Wspólny dysk konta jest chwilowo niedostępny.') :accountBlocked?(ownItems.length+otherReservations.length>=user.max_projects?'Osiągnięto limit liczby projektów konta.':`Brak wolnego przydziału: ${allocated} MB jest przypisane projektom lub rezerwacjom. Poproś administratora o zmianę limitu lub zwolnij niepotrzebną rezerwację.`):`Przydział dysku: ${storageMb} MB z limitu konta ${formatBytes(user.storage_quota_mb*1048576)}.`}</div>
  {shared&&disk&&!sharedProjectAdmission(disk,projectCount,user.max_projects)&&<p role="alert" className="error">{projectCount>=user.max_projects?'Osiągnięto limit liczby projektów konta.':'Brak miejsca na utworzenie projektu we wspólnym dysku konta. Usuń niepotrzebne pliki lub skontaktuj się z administratorem.'}</p>}
  {diskError&&<p role="alert" className="error">{diskError} <button type="button" onClick={()=>setRevision(value=>value+1)}>Sprawdź dysk ponownie</button></p>}
  {runtime==='static'&&<p className="muted">Ta opcja obsługuje wyłącznie pliki HTML, CSS i JavaScript. Nie udostępnia PHP, terminala, SFTP, baz danych ani instalowania pakietów.</p>}
  {blockedByCapacity&&<div className="capacity-request-callout" role="status"><p>{REQUEST_LIMIT_MESSAGE}</p><button type="button" disabled={pending} onClick={requestPlace}>Złóż wniosek</button></div>}
  {(error||loadError)&&<div role="alert" className="error">{error||loadError}</div>}
  <div className="actions"><button type="button" disabled={pending} onClick={close}>Anuluj</button><button className="primary" disabled={pending||loading||!capacity||blockedByCapacity||accountBlocked||invalidSelection}>{pending?'Tworzenie…':'Utwórz projekt'}</button></div>
 </form></Modal>;
}
