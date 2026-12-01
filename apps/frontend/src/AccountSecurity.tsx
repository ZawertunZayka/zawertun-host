import {useEffect,useState,type FormEvent,type ReactNode} from 'react';
import {api} from './api';

type ErrorText=(error:unknown)=>string;
type NavigationProps={go:(path:string)=>void;themeButton:ReactNode;describeError:ErrorText};

export function PasswordRecovery({reset,go,themeButton,describeError,onRecovered}:NavigationProps&{reset:boolean;onRecovered:()=>void}){
 const [token]=useState(()=>new URLSearchParams(location.hash.slice(1)).get('token'));
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[completed,setCompleted]=useState(false);
 const invalid=reset&&!/^[A-Za-z0-9_-]{43}$/.test(token??'');

 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const values=new FormData(event.currentTarget);
  const password=values.get('password');
  if(reset&&password!==values.get('confirmPassword')){
   setError('Wpisane hasła różnią się.');
   return;
  }
  setError('');
  setBusy(true);
  try{
   if(reset){
    await api('/auth/password/reset','POST',{token,password});
    history.replaceState(null,'',location.pathname);
    onRecovered();
   }
   else await api('/auth/password/request','POST',{email:values.get('email')});
   setCompleted(true);
  }catch(cause){setError(describeError(cause));}
  finally{setBusy(false);}
 }

 return <div className="auth">
  <div className="auth-brand"><span className="mark">Z</span><h1>Zawertun Host</h1></div>
  <section className="auth-card">
   {themeButton}
   <h2>{reset?'Ustaw nowe hasło':'Odzyskaj dostęp do konta'}</h2>
   {completed?<p role="status" className="success">{reset
    ?'Hasło zostało zmienione, a poprzednie sesje zakończone.'
    :'Jeśli adres należy do aktywnego konta z potwierdzonym e-mailem, wyślemy link do zmiany hasła.'}</p>
   :invalid?<p role="alert" className="error">Link jest nieprawidłowy. Poproś o nowy link.</p>
   :<form onSubmit={submit}>
    {reset?<><label>Nowe hasło<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={128} required/></label>
     <label>Powtórz hasło<input name="confirmPassword" type="password" autoComplete="new-password" minLength={12} maxLength={128} required/></label></>
    :<label>Adres e-mail<input name="email" type="email" autoComplete="email" maxLength={254} required/></label>}
    {error&&<p role="alert" className="error">{error}</p>}
    <button className="primary" disabled={busy}>{busy?'Proszę czekać…':reset?'Zapisz hasło':'Wyślij link'}</button>
   </form>}
   {invalid&&<button className="link" onClick={()=>go('/forgot-password')}>Poproś o nowy link</button>}
   <button className="link" onClick={()=>go('/login')}>Wróć do logowania</button>
  </section>
 </div>;
}

type ActiveSession={id:string;current:boolean;created_at:string|null;expires_at:string};

export function ActiveSessions({describeError}: {describeError:ErrorText}){
 const [sessions,setSessions]=useState<ActiveSession[]|null>(null);
 const [error,setError]=useState(''),[revoking,setRevoking]=useState<string|null>(null);
 const formatDate=(date:string)=>new Date(date).toLocaleString('pl-PL');

 useEffect(()=>{
  let active=true;
  api('/me/sessions').then(rows=>{if(active)setSessions(rows);})
    .catch(cause=>{if(active)setError(describeError(cause));});
  return()=>{active=false;};
 },[describeError]);

 async function revoke(id:string){
  setRevoking(id);
  setError('');
  try{
   await api('/me/sessions/'+id,'DELETE');
   setSessions(previous=>previous?.filter(session=>session.id!==id)??null);
  }catch(cause){setError(describeError(cause));}
  finally{setRevoking(null);}
 }

 return <section className="panel">
  <h2>Aktywne sesje</h2>
  {error&&<p role="alert" className="error">{error}</p>}
  {sessions===null&&!error&&<p role="status">Wczytywanie sesji…</p>}
  {sessions?.length===0&&<p>Brak aktywnych sesji.</p>}
  {sessions?.map(session=><div className="actions" key={session.id}>
   <p><strong>{session.current?'Bieżąca sesja':'Sesja na innym urządzeniu'}</strong>
    {session.created_at&&<> · Rozpoczęta {formatDate(session.created_at)}</>}
    <> · Wygasa {formatDate(session.expires_at)}</></p>
   {!session.current&&<button disabled={revoking!==null} onClick={()=>void revoke(session.id)}>
    {revoking===session.id?'Kończenie…':'Zakończ sesję'}
   </button>}
  </div>)}
 </section>;
}
