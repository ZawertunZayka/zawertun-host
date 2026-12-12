import {useEffect,useState} from 'react';
import {Code2,Server} from 'lucide-react';
import {projectCapacity,TYPE_LABELS,type ProjectCapacity} from './projectRequestsApi';

export function HostingCapacity({go}:{go:(path:string)=>void}){
 const [capacity,setCapacity]=useState<ProjectCapacity|null>(null),[failed,setFailed]=useState(false),[revision,setRevision]=useState(0);
 useEffect(()=>{
  let active=true;setCapacity(null);setFailed(false);
  projectCapacity().then(value=>{if(active)setCapacity(value)}).catch(()=>{if(active)setFailed(true)});
  return()=>{active=false};
 },[revision]);
 return <section className="capacity-summary" aria-labelledby="hosting-capacity-title">
  <div className="capacity-summary-heading"><h2 id="hosting-capacity-title">Miejsca na hosting</h2><small>Aktualna dostępność na platformie</small></div>
  {!capacity?(failed?<div role="status">Nie udało się sprawdzić dostępności. <button onClick={()=>setRevision(value=>value+1)}>Spróbuj ponownie</button></div>:<p role="status">Sprawdzanie dostępności miejsc…</p>):<div className="capacity-summary-grid">
   {(['static','php'] as const).map(type=>{
    const slot=capacity[type],available=Math.min(slot.available,capacity.total.available),href=available>0?`/projects?create=1&type=${type}`:`/requests?create=1&type=${type}`,Icon=type==='static'?Code2:Server;
    return <article className="capacity-slot" key={type}>
     <Icon size={20} aria-hidden="true"/><div><strong>{TYPE_LABELS[type]}</strong><small>Wolne miejsca: {available} · limit {slot.limit}</small></div>
     <a className="button" aria-label={`${available>0?'Utwórz projekt':'Złóż wniosek'} ${TYPE_LABELS[type]}`} href={href} onClick={event=>{event.preventDefault();go(href)}}>{available>0?'Utwórz projekt':'Złóż wniosek'}</a>
    </article>;
   })}
  </div>}
 </section>;
}
