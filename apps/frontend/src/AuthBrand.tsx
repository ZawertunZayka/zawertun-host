import type {ReactNode} from 'react';
import {ArrowUpRight,Code2,Folder,Globe,Heart} from 'lucide-react';

export function AuthBrand({title,description}:{title?:ReactNode;description?:string}){
 return <div className="auth-brand">
  <div className="auth-brand-identity"><span className="mark">Z</span><strong>ZSTI Host</strong></div>
  <span className="eyebrow">HOSTING DLA UCZNIÓW ZSTI GLIWICE</span>
  <h1>{title??<>Twoje pomysły.<br/>Własny adres.</>}</h1>
  <p>{description??'Od pierwszej strony do własnej aplikacji. Twórz, publikuj i ucz się we własnym tempie.'}</p>
  <ul className="auth-brand-features">
   <li><Code2 size={18} aria-hidden="true"/><span><strong>HTML, CSS, JavaScript i PHP</strong><small>Wybierz środowisko dla swojego projektu.</small></span></li>
   <li><Folder size={18} aria-hidden="true"/><span><strong>Pliki i edytor w przeglądarce</strong><small>Pracuj nad stroną z jednego miejsca.</small></span></li>
   <li><Globe size={18} aria-hidden="true"/><span><strong>Własny adres strony</strong><small>Udostępnij projekt innym.</small></span></li>
  </ul>
  <div className="auth-brand-footer">
   <small>PLATFORMA EDUKACYJNA · ZAWERTUN HOST</small>
   <a className="auth-site-link" href="https://zawertun.com" target="_blank" rel="noreferrer">Odwiedź zawertun.com <ArrowUpRight size={14}/></a>
   <a className="auth-site-link" href="/donate">Wesprzyj projekt <Heart size={14}/></a>
  </div>
 </div>;
}
