import {useEffect,useState,type FormEvent,type ReactNode} from 'react';
import {api} from './api';
import {AuthBrand} from './AuthBrand';

export type AuthOptions={net2ftp?:boolean;mode:'legacy'|'microsoft'|'school_email';registrationOpen:boolean;schoolDomain:string};
type LoginProps={themeButton:ReactNode;describeError:(cause:unknown)=>string;go:(path:string)=>void};
const statusMessages:Record<string,string>={
 invalid:'Sesja logowania wygasła albo link został już użyty. Rozpocznij logowanie ponownie.',
 denied:'Szkoła nie przyznała temu kontu dostępu do ZSTI Host albo logowanie zostało przerwane.',
 conflict:'Konto Microsoft jest już połączone z innym kontem ZSTI Host. Skontaktuj się z administratorem.',
 capacity:'Osiągnięto limit kont ZSTI Host. Skontaktuj się z administratorem.',
 unavailable:'Nie udało się dokończyć logowania. Spróbuj ponownie.',
};

function LoginLayout({themeButton,children}:{themeButton:ReactNode;children:ReactNode}){
 return <div className="auth">
  <AuthBrand/>
  <section className="auth-card">{themeButton}{children}</section>
 </div>;
}

export function SchoolLogin({themeButton,describeError,go,schoolDomain,net2ftp}:LoginProps&{schoolDomain:string;net2ftp?:boolean}){
 const [link,setLink]=useState(false),[busy,setBusy]=useState(false);
 const [adminMfa,setAdminMfa]=useState(()=>new URLSearchParams(location.search).get('school')==='admin-otp');
 const [totpInfo,setTotpInfo]=useState<{configured:boolean;secret?:string;accountName?:string}|null>(null);
 const [error,setError]=useState(()=>statusMessages[new URLSearchParams(location.search).get('school')??'']??'');
 useEffect(()=>{
  if(!adminMfa)return;
  api('/auth/microsoft/admin-totp/setup','POST',{}).then(setTotpInfo).catch(cause=>setError(describeError(cause)));
 },[adminMfa,describeError]);
 async function start(credentials?:{identifier:string;password:string}){
  setBusy(true);
  setError('');
  try{
   const {url}=await api('/auth/microsoft/start','POST',credentials?{linkTo:credentials}:{});
   const destination=new URL(url);
   if(destination.origin!=='https://login.microsoftonline.com')throw new Error('Nieprawidłowy adres logowania Microsoft.');
   location.assign(destination.href);
  }catch(cause){setError(describeError(cause));setBusy(false);}
 }
 function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const data=new FormData(event.currentTarget);
  void start({identifier:String(data.get('identifier')),password:String(data.get('password'))});
 }
 async function verifyAdmin(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const otp=String(new FormData(event.currentTarget).get('otp')??'');
  setBusy(true);setError('');
  try{await api('/auth/microsoft/admin-totp/verify','POST',{otp});location.assign('/');}
  catch(cause){setError(describeError(cause));setBusy(false);}
 }
 return <LoginLayout themeButton={themeButton}>
  {adminMfa?<>
   <h2>Dodatkowe zabezpieczenie administratora</h2>
   {totpInfo?.secret&&<div role="status" className="success">
    <p>Dodaj ten klucz do aplikacji uwierzytelniającej jako konto czasowe (TOTP, 6 cyfr, 30 sekund):</p>
    <code>{totpInfo.secret}</code>
    <p>Klucz jest wyświetlany tylko podczas konfiguracji. Zachowaj go prywatnie.</p>
   </div>}
   {totpInfo===null&&!error&&<p>Przygotowuję konfigurację aplikacji uwierzytelniającej…</p>}
   {error&&<p role="alert" className="error">{error}</p>}
   {totpInfo&&<form onSubmit={verifyAdmin}>
    <p>{totpInfo.configured?'Potwierdź logowanie kodem z aplikacji uwierzytelniającej.':'Po dodaniu klucza wpisz wygenerowany kod, aby zakończyć konfigurację.'}</p>
    <label>Kod jednorazowy<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required autoFocus/></label>
    <button className="primary" disabled={busy}>{busy?'Proszę czekać…':'Potwierdź kod'}</button>
   </form>}
  </>:<>
  <h2>Zaloguj się kontem szkolnym</h2>
  <p>Wybierz konto w domenie <strong>{schoolDomain}</strong>. Hasło szkolne wpisujesz wyłącznie na stronie Microsoft.</p>
  {error&&<p role="alert" className="error">{error}</p>}
  {link?<form onSubmit={submit}>
   <p>Jeśli masz już konto Zawertun Host, połącz je przed pierwszym logowaniem przez Microsoft, aby zachować projekty.</p>
   <label>Dotychczasowy login lub e-mail Zawertun Host<input name="identifier" autoComplete="username" required maxLength={254}/></label>
   <label>Dotychczasowe hasło Zawertun Host<input type="password" name="password" autoComplete="current-password" minLength={12} maxLength={128} required/></label>
   <button className="primary" disabled={busy}>{busy?'Proszę czekać…':'Połącz i przejdź do Microsoft'}</button>
  </form>:<button className="primary" disabled={busy} onClick={()=>void start()}>{busy?'Proszę czekać…':'Zaloguj się przez Microsoft'}</button>}
  <button className="link" disabled={busy} onClick={()=>{setLink(!link);setError('')}}>
   {link?'Wróć do logowania':'Połącz istniejące konto Zawertun Host'}
  </button>
  <a className="link" href="/terms" onClick={event=>{event.preventDefault();go('/terms')}}>Zasady korzystania</a>
  <nav className="actions" aria-label="Informacje">
   {net2ftp&&<a href="/net2ftp">Net2FTP</a>}<a href="/privacy">Prywatność</a><a href="/report-abuse">Zgłoś nadużycie</a><a href="/status">Stan usług</a>
  </nav>
  </>}
 </LoginLayout>;
}

export function EmergencyAdminLogin({themeButton,describeError,go,onLogin}:LoginProps&{onLogin:()=>Promise<void>}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const payload=Object.fromEntries(new FormData(event.currentTarget));
  setBusy(true);
  setError('');
  try{await api('/auth/emergency','POST',payload);await onLogin();}
  catch(cause){setError(describeError(cause));}
  finally{setBusy(false);}
 }
 return <LoginLayout themeButton={themeButton}>
  <h2>Awaryjne logowanie administratora</h2>
  <p>Użyj lokalnego konta administratora Zawertun Host i kodu z aplikacji uwierzytelniającej.</p>
  <form onSubmit={submit}>
   <label>Login administratora<input name="identifier" autoComplete="username" required maxLength={254}/></label>
   <label>Lokalne hasło administratora<input name="password" type="password" autoComplete="current-password" minLength={12} maxLength={128} required/></label>
   <label>Kod z aplikacji<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required/></label>
   {error&&<p role="alert" className="error">{error}</p>}
   <button disabled={busy} className="primary">{busy?'Proszę czekać…':'Zaloguj się jako administrator'}</button>
  </form>
  <button className="link" onClick={()=>go('/login')}>Wróć do logowania</button>
  <nav className="actions" aria-label="Informacje">
   <a href="/privacy">Prywatność</a><a href="/report-abuse">Zgłoś nadużycie</a><a href="/status">Stan usług</a>
  </nav>
 </LoginLayout>;
}
