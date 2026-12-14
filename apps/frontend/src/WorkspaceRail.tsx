import {Database,File,Globe,HelpCircle,LayoutDashboard,Server,Settings} from 'lucide-react';

/** Desktop shortcuts share the same router and permission surface as the sidebar. */
export function WorkspaceRail({path,go}:{path:string;go:(path:string)=>void}){
 const shortcuts=[
  {path:'/dashboard',label:'Przegląd',Icon:LayoutDashboard},
  {path:'/projects',label:'Projekty',Icon:Server},
  {path:'/files',label:'Pliki',Icon:File},
  {path:'/databases',label:'Bazy danych',Icon:Database},
  {path:'/help',label:'Pomoc',Icon:HelpCircle},
 ];
 return <nav className="workspace-rail" aria-label="Szybka nawigacja">
  <a className="rail-brand" href="/dashboard" aria-label="ZSTI Host — przegląd" onClick={event=>{event.preventDefault();go('/dashboard')}}><Globe size={23}/></a>
  <div className="rail-shortcuts">{shortcuts.map(({path:target,label,Icon})=>{
   const active=path===target||(target==='/projects'&&path.startsWith('/projects/'));
   return <button key={target} type="button" className={active?'selected':''} aria-current={active?'page':undefined} aria-label={`Skrót: ${label}`} title={label} onClick={()=>go(target)}><Icon size={20}/></button>;
  })}</div>
  <button type="button" className={`rail-settings ${path==='/settings'?'selected':''}`} aria-label="Skrót: Ustawienia" title="Ustawienia" onClick={()=>go('/settings')}><Settings size={20}/></button>
 </nav>;
}
