import {useEffect,useState,type FormEvent} from 'react';
import {api,humanError} from './api';
import {Modal} from './ui';

export default function Net2ftpAccess({id,running}:{id:string;running:boolean}){
 const [info,setInfo]=useState<{login:string;slug:string;enabled:boolean}|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [confirm,setConfirm]=useState(false);
 const endpoint='/projects/'+id+'/net2ftp/access';
 useEffect(()=>{let alive=true;api(endpoint).then(x=>{if(alive)setInfo(x)}).catch(e=>{if(alive)setError(humanError(e))});return()=>{alive=false}},[endpoint]);
 async function update(e?:FormEvent<HTMLFormElement>){
  e?.preventDefault();
  if(!info||busy)return;
  const form=e?.currentTarget;
  const fields=form?new FormData(form):null;
  setError('');setNotice('');
  if(fields&&fields.get('password')!==fields.get('repeat'))return setError('Hasła muszą być identyczne.');
  setBusy(true);
  try{
   if(fields)await api(endpoint,'PUT',{password:fields.get('password')});
   else await api(endpoint,'DELETE');
   setInfo({...info,enabled:!!fields});form?.reset();
   setNotice(fields?'Zapisano hasło. Poprzednia sesja Net2FTP wygasła.':'Dostęp przez hasło został wyłączony.');
  }catch(e){setError(humanError(e))}finally{setBusy(false);setConfirm(false)}
 }
 return <div className="net2ftp-panel">
  <div><h3>Osobne logowanie do Net2FTP</h3>
   <p>Hasło daje dostęp do plików tego projektu bez logowania przez Microsoft. Nie używaj hasła szkolnego.</p>
   {info&&<><p>Użytkownik · <code>{info.login}</code></p>
    {info.enabled&&<a href={'/net2ftp?projekt='+encodeURIComponent(info.slug)} target="_blank" rel="noopener noreferrer">Strona logowania Net2FTP ↗</a>}
    {!running&&<p>Uruchom projekt, aby korzystać z Net2FTP.</p>}
    <form method="post" onSubmit={update}>
     <label>Nowe hasło projektu<input name="password" type="password" minLength={12} maxLength={128} required autoComplete="new-password" placeholder="Minimum 12 znaków"/></label>
     <label>Powtórz hasło<input name="repeat" type="password" minLength={12} maxLength={128} required autoComplete="new-password"/></label>
     <div className="actions"><button type="submit" disabled={busy||!running}>{busy?'Proszę czekać…':info.enabled?'Zmień hasło':'Ustaw hasło'}</button>
     {info.enabled&&<button type="button" className="danger" disabled={busy} onClick={()=>setConfirm(true)}>Wyłącz dostęp</button>}</div>
    </form></>}
   {error&&<p className="error" role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
   {confirm&&<Modal title="Wyłączyć logowanie do Net2FTP?" onClose={()=>setConfirm(false)}><p>Hasło i aktywna sesja tego projektu zostaną unieważnione.</p>
    <button disabled={busy} onClick={()=>setConfirm(false)}>Anuluj</button>
    <button className="danger" disabled={busy} onClick={()=>void update()}>Wyłącz</button></Modal>}
  </div>
 </div>;
}
