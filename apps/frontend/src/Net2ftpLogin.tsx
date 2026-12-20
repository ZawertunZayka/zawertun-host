import {useEffect,useRef,useState,type FormEvent} from 'react';
import {FolderKey,LogOut} from 'lucide-react';
import {api,humanError} from './api';
import './net2ftp-login.css';

type Session={path:string;name:string;bridge:string;remaining:number};
const pathPattern=/^\/_net2ftp\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/client$/;
function validated(session:Session){
 if(!Number.isInteger(session.remaining)||session.remaining<1||session.remaining>900||!pathPattern.test(session.path)||!/^[a-f0-9]{64}$/.test(session.bridge))throw new Error('Nieprawidłowa sesja Net2FTP');
 return session;
}

function Client({session,onLogout}:{session:Session;onLogout:()=>void}){
 const frame=useRef<HTMLIFrameElement>(null);
 const [error,setError]=useState('');
 const [target]=useState(()=>'ftp-'+crypto.randomUUID());
 useEffect(()=>{
  let pending=false;
  const ready=()=>{pending=false};
  const frameElement=frame.current!;
  function submit(e:MessageEvent){
   if(e.source!==frameElement.contentWindow||e.origin!=='null'||e.data?.kind!=='net2ftp.submit'||
      e.data.proof!==session.bridge||pending)return;
   const fields=e.data.fields;
   if(!Array.isArray(fields)||fields.length>900)return setError('Zbyt wiele pól formularza.');
   let size=0;
   for(const pair of fields){
    if(!Array.isArray(pair)||pair.length!==2||typeof pair[0]!=='string'||pair[0].length>256||
       !(typeof pair[1]==='string'||pair[1] instanceof File))return;
    if(pair[0]==='state'&&pair[1]==='logout'){onLogout();return}
    size+=typeof pair[1]==='string'?new Blob([pair[1]]).size:pair[1].size;
   }
   if(size>20*1024*1024)return setError('Formularz przekracza 20 MB.');
   const form=document.createElement('form');
   form.method='post';form.target=target;form.action=session.path;form.enctype='multipart/form-data';
   // Form fields cannot supply a URL, a frame name or shadow form.submit().
   form.addEventListener('formdata',e=>{for(const [k,v] of fields)e.formData.append(k,v)});
   pending=true;setError('');
   document.body.append(form);
   try{form.submit()}finally{form.remove()}
  }
  window.addEventListener('message',submit);
  frameElement.addEventListener('load',ready);
  return ()=>{window.removeEventListener('message',submit);frameElement.removeEventListener('load',ready)};
 },[session,target,onLogout]);
 return <section className="n2f-client">
  <header><strong>Net2FTP · {session.name}</strong><button onClick={onLogout}><LogOut size={16}/> Wyloguj</button></header>
  {error&&<p role="alert">{error}</p>}
  <iframe title="Net2FTP" name={target} ref={frame} src={session.path} sandbox="allow-scripts allow-forms allow-downloads" referrerPolicy="no-referrer"/>
 </section>;
}

export default function Net2ftpLogin(){
 const [session,setSession]=useState<Session|null>(null);
 const [error,setError]=useState(''),[busy,setBusy]=useState(true),[enabled,setEnabled]=useState(false);
 const slug=new URLSearchParams(location.search).get('projekt');
 const project=slug&&/^[a-z][a-z0-9-]{1,30}[a-z0-9]$/.test(slug)?slug:'';
 useEffect(()=>{
  document.title='Net2FTP · ZSTI Host';
  api('/auth/options').then(async options=>{
   if(options.net2ftp!==true)return;
   setEnabled(true);
   const active=await api('/net2ftp/session').catch(e=>{if(e.status!==401)throw e});
   if(active&&(!project||active.slug===project))setSession(validated(active));
  }).catch(e=>setError(humanError(e))).finally(()=>setBusy(false));
 },[project]);
 useEffect(()=>{
  if(!session)return;
  const timer=window.setTimeout(()=>{
   setSession(null);setError('Sesja Net2FTP wygasła. Zaloguj się ponownie.');
  },session.remaining*1000);
  return ()=>window.clearTimeout(timer);
 },[session]);
 async function login(e:FormEvent<HTMLFormElement>){
  e.preventDefault();if(busy)return;
  const form=e.currentTarget,fields=new FormData(form);
  const username=String(fields.get('username')).trim();
  const login=project?username+'/'+project:username;
  setBusy(true);setError('');
  try{setSession(validated(await api('/net2ftp/login','POST',{login,password:fields.get('password')})))}
  catch(e){setError(humanError(e))}
  finally{(form.elements.namedItem('password') as HTMLInputElement).value='';setBusy(false)}
 }
 async function logout(){
  if(busy)return;
  setBusy(true);setError('');
  try{await api('/net2ftp/logout','POST',{});setSession(null)}
  catch(e){setError(humanError(e))}
  finally{setBusy(false)}
 }
 if(session)return <>{error&&<p className="error" role="alert">{error}</p>}<Client session={session} onLogout={logout}/></>;
 return <main className="n2f-screen"><div className="n2f-box">
  <header><FolderKey size={25}/> <strong>net2ftp</strong><span>ZSTI Host</span></header>
  <div className="n2f-content">
   <div><h1>Logowanie</h1>
   {error&&<p className="error" role="alert">{error}</p>}
   {enabled?<form method="post" onSubmit={login}>
    <label>Użytkownik<input name="username" required maxLength={96} autoCapitalize="none" autoComplete="username" spellCheck={false}/></label>
    <label>Hasło projektu<input name="password" type="password" required minLength={12} maxLength={128} autoComplete="current-password"/></label>
    <button disabled={busy}>{busy?'Proszę czekać…':'Zaloguj się'}</button>
   </form>:<p role="status">{busy?'Sprawdzam dostępność…':'Net2FTP jest wyłączony na tym serwerze.'}</p>}</div>
   <aside><h2>{project?'Projekt · '+project:'Dostęp do plików'}</h2>
    <p>Wpisz login ZSTI Host i osobne hasło ustawione w zakładce SFTP projektu.</p>
    {!project&&<p>Masz kilka projektów? Użyj formatu <b>login/nazwa-subdomeny</b>.</p>}
    <strong>Nie podawaj hasła szkolnego.</strong>
    <p>Sesja wygasa po 15 minutach.</p>
   </aside>
  </div>
  <footer><a href="/">Wróć do panelu ZSTI Host</a></footer>
 </div></main>;
}
