import React,{useEffect,useId,useRef} from 'react';

export function Modal({title,onClose,children,showClose=true}:{title:string,onClose:()=>void,children:React.ReactNode,showClose?:boolean}){
 const ref=useRef<HTMLDialogElement>(null),titleId=useId();
 useEffect(()=>{const dialog=ref.current;dialog?.showModal();return()=>dialog?.close()},[]);
 return <dialog ref={ref} className="modal-card" aria-labelledby={titleId} onCancel={e=>{e.preventDefault();onClose()}} onClick={e=>{if(e.target===e.currentTarget)onClose()}}>
  <div className="dialog-heading"><h2 id={titleId}>{title}</h2>{showClose&&<button type="button" className="icon-button" aria-label="Zamknij okno" onClick={onClose}>×</button>}</div>{children}
 </dialog>;
}

export function ResourceMeter({used,total,label}:{used:number,total:number,label:string}){
 const percent=total>0?Math.min(100,Math.max(0,used/total*100)):0;
 return <div className="resource-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={used}><span style={{width:`${percent}%`}}/></div>;
}

export function formatBytes(value:number|undefined){
 if(value===undefined||!Number.isFinite(value))return '—';
 const n=Math.max(0,value),unit=n>=1024**3?'GB':n>=1024**2?'MB':n>=1024?'KB':'B';
 const scale={GB:1024**3,MB:1024**2,KB:1024,B:1}[unit];
 return `${new Intl.NumberFormat('pl-PL',{maximumFractionDigits:unit==='B'?0:1}).format(n/scale)} ${unit}`;
}
