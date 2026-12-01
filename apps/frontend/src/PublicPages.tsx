import {useEffect,useState,type ReactNode,type FormEvent} from 'react';
import {api,humanError} from './api';

type Props={page:string;themeButton:ReactNode;go:(path:string)=>void};
type Snapshot={backend:string;postgres:string;mariadb:string;docker:string;storage:string;checkedAt:string};
const serviceNames:Record<string,string>={backend:'Panel i API',postgres:'Dane platformy',mariadb:'Bazy danych projektów',docker:'Środowiska projektów',storage:'Pliki projektów'};
const statuses:Record<string,string>={new:'Nowe',reviewing:'W trakcie analizy',resolved:'Rozwiązane',dismissed:'Zamknięte'};
const categories:Record<string,string>={phishing:'Wyłudzanie danych',malware:'Złośliwe oprogramowanie',illegal:'Treści niezgodne z prawem',other:'Inne naruszenie'};

export function PublicPage({page,themeButton,go}:Props){
 return <div className="terms-shell">
  <header><a className="brand" href="/login" onClick={event=>{event.preventDefault();go('/login')}}><span className="mark">Z</span><span>ZSTI<b>HOST</b></span></a>{themeButton}</header>
  <main className="terms-content">
   {page==='/status'?<ServiceStatus/>:page==='/report-abuse'?<ReportAbuse/>:<PrivacyPolicy/>}
   <nav className="actions" aria-label="Informacje o platformie">
    {['/login','/terms','/privacy','/report-abuse','/status'].filter(path=>path!==page).map(path=>
     <a key={path} href={path} onClick={event=>{event.preventDefault();go(path)}}>{({
      '/login':'Logowanie','/terms':'Regulamin','/privacy':'Prywatność','/report-abuse':'Zgłoś nadużycie','/status':'Stan usług',
     } as Record<string,string>)[path]}</a>)}
   </nav>
  </main>
 </div>;
}

function ServiceStatus(){
 const [snapshot,setSnapshot]=useState<Snapshot|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true);
 async function refresh(){
  setLoading(true);
  try{
   const response=await fetch('/api/public/status',{signal:AbortSignal.timeout(10000)});
   if(!response.ok)throw new Error();
   setSnapshot(await response.json());
   setError('');
  }catch{setError('Nie można potwierdzić bieżącego stanu usług.');}
  finally{setLoading(false);}
 }
 useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),30000);return()=>clearInterval(timer);},[]);
 return <>
  <h1>Stan usług ZSTI Host</h1>
  {error&&<p role="alert" className="error">{error}</p>}
  {loading&&!snapshot&&<p role="status">Sprawdzanie usług…</p>}
  {snapshot&&<section className="panel"><dl className="info-grid">
   {Object.entries(serviceNames).map(([name,label])=><div key={name}><dt>{label}</dt><dd>{snapshot[name as keyof Snapshot]==='ok'?'Działa prawidłowo':'Chwilowo niedostępne'}</dd></div>)}
  </dl><p>Ostatnie sprawdzenie {new Date(snapshot.checkedAt).toLocaleString('pl-PL')}</p></section>}
  <button disabled={loading} onClick={()=>void refresh()}>{loading?'Sprawdzanie…':'Sprawdź ponownie'}</button>
 </>;
}

function ReportAbuse(){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[id,setId]=useState('');
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const data=Object.fromEntries(new FormData(event.currentTarget));
  setBusy(true);
  setError('');
  try{const response=await api('/public/abuse','POST',data);setId(response.id);}
  catch(cause){setError(humanError(cause));}
  finally{setBusy(false);}
 }
 return <>
  <h1>Zgłoś nadużycie</h1>
  <p>Opisz naruszenie na stronie hostowanej przez ZSTI Host. Formularz można wysłać bez konta. Zgłoszenie otrzyma administrator platformy.</p>
  {id?<section className="panel" role="status"><h2>Zgłoszenie zostało zapisane</h2><p>Numer zgłoszenia <code>{id}</code></p><p>Kontakt z operatorem <a href="mailto:lekse2122@gmail.com">lekse2122@gmail.com</a></p></section>
  :<form onSubmit={submit} className="panel">
   <label>Adres strony<input name="url" type="url" maxLength={2048} required placeholder="https://projekt.zawertun.com/"/></label>
   <label>Rodzaj naruszenia<select name="category">{Object.entries(categories).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
   <label>Opis naruszenia<textarea name="description" rows={6} minLength={20} maxLength={4000} required/></label>
   <label>Kontakt e-mail do odpowiedzi (opcjonalnie)<input name="email" type="email" maxLength={254} autoComplete="email"/></label>
   <p>Podaj informacje potrzebne do sprawdzenia sprawy. Unikaj haseł, tokenów i danych innych osób.</p>
   <a href="/privacy">Informacja o przetwarzaniu danych</a>
   {error&&<p role="alert" className="error">{error}</p>}
   <button className="primary" disabled={busy}>{busy?'Wysyłanie…':'Wyślij zgłoszenie'}</button>
  </form>}
 </>;
}

function PrivacyPolicy(){
 return <>
  <h1>Polityka prywatności ZSTI Host</h1>
  <p className="terms-required">Projekt do zatwierdzenia przez operatora i szkołę oraz do dalszej weryfikacji prawnej przed publicznym uruchomieniem.</p>
  <section className="panel"><h2>Operator i kontakt</h2>
   <p>Kontakt techniczny platformy <a href="mailto:lekse2122@gmail.com">lekse2122@gmail.com</a>. Operator i szkoła muszą ustalić administratora danych, jego pełną tożsamość oraz zakres odpowiedzialności przed udostępnieniem usługi uczniom. Dane inspektora ochrony danych należy opublikować po jego wyznaczeniu.</p>
  </section>
  <section className="panel"><h2>Zakres i cel danych</h2>
   <p>Platforma przechowuje lokalny identyfikator konta, nazwę użytkownika, identyfikator organizacji i obiektu Microsoft, projekty, uprawnienia współpracowników, dane baz, zgłoszenia wsparcia i nadużyć oraz dziennik działań. W wariancie pocztowym przetwarza szkolny adres i skrót osobnego hasła do hostingu.</p>
   <p>Logowanie Microsoft służy sprawdzeniu szkolnej tożsamości i prawa dostępu. Platforma korzysta z podstawowych claimów OpenID Connect i ewentualnego członkostwa grupy. Treści projektów i zgłoszeń wsparcia są przetwarzane w celu działania funkcji wybranych przez użytkownika, a logi służą bezpieczeństwu i rozpatrywaniu naruszeń.</p>
   <p>Operator ze szkołą musi potwierdzić podstawy prawne każdego celu, w szczególności dostęp do usługi edukacyjnej i obsługę kont uczniów. Akceptacja regulaminu jest zapisem akceptacji zasad korzystania z platformy.</p>
  </section>
  <section className="panel"><h2>Odbiorcy i zabezpieczenia</h2>
   <p>Administratorzy mają dostęp wymagany do utrzymania usługi, rozpatrywania pomocy i bezpieczeństwa. Właściciel projektu kontroluje uprawnienia współpracowników. Publicznie udostępnione pliki projektu są dostępne odwiedzającym stronę.</p>
   <p>Microsoft obsługuje logowanie, Cloudflare pośredniczy w ruchu, a zatwierdzony dostawca poczty może dostarczać wiadomości systemowe. Opcjonalny bot Telegram obsługuje administrację i wsparcie. Operator musi zatwierdzić umowy powierzenia, listę dostawców i ewentualne transfery poza EOG.</p>
   <p>Sesje korzystają z chronionych cookie, tokeny są przechowywane jako skróty, a sekrety baz projektów są szyfrowane po stronie serwera. Dostęp administratora wymaga TOTP. Publiczny hosting wymaga także ochrony własnych aplikacji użytkownika.</p>
  </section>
  <section className="panel"><h2>Retencja i prawa użytkownika</h2>
   <p>Sesja Microsoft wygasa po ośmiu godzinach, a sesja lokalna po dobie. Dziennik działań ma retencję 90 dni. Nowe archiwa usuniętych projektów są usuwane po 30 dniach. Domyślna lokalna retencja kopii wynosi siedem dni, a retencję zewnętrzną ustala operator.</p>
   <p>Projekty i sprawy wsparcia są przechowywane podczas korzystania z funkcji. Operator musi ustalić terminy zamykania kont absolwentów, usuwania starych spraw oraz retencję historycznych archiwów przed uruchomieniem usługi.</p>
   <p>Można wystąpić o dostęp, sprostowanie, usunięcie, ograniczenie przetwarzania, przeniesienie danych lub sprzeciw w zakresie wynikającym z właściwej podstawy prawnej. Jeżeli przetwarzanie opiera się na zgodzie, można ją wycofać. Wnioski kieruj do operatora. Przysługuje prawo skargi do Prezesa Urzędu Ochrony Danych Osobowych.</p>
   <p>Źródła do dalszej weryfikacji <a href="https://eur-lex.europa.eu/eli/reg/2016/679/" target="_blank" rel="noreferrer">RODO</a> oraz <a href="https://uodo.gov.pl/pl/383/479" target="_blank" rel="noreferrer">poradnik UODO dla szkół</a>.</p>
  </section>
  <section className="panel"><h2>Cookie i dobrowolne dane</h2><p>Panel używa cookie sesji i jednorazowego logowania oraz lokalnej pamięci motywu interfejsu. Dane kontaktowe w zgłoszeniu nadużycia są dobrowolne i ułatwiają odpowiedź.</p></section>
 </>;
}

type AbuseReport={id:string;url:string;category:string;description:string;reporter_email:string|null;status:string;admin_note:string;created_at:string};

export function AbuseAdmin(){
 const [reports,setReports]=useState<AbuseReport[]|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const load=()=>api('/admin/abuse').then(setReports);
 useEffect(()=>{void load().catch(cause=>setError(humanError(cause)));},[]);
 async function update(event:FormEvent<HTMLFormElement>,id:string){
  event.preventDefault();
  const values=Object.fromEntries(new FormData(event.currentTarget));
  setBusy(true);setError('');
  try{await api('/admin/abuse/'+id,'PATCH',values);await load();}
  catch(cause){setError(humanError(cause));}
  finally{setBusy(false);}
 }
 return <><h1>Zgłoszenia nadużyć</h1>{error&&<p role="alert" className="error">{error}</p>}
  {reports===null&&!error&&<p role="status">Wczytywanie zgłoszeń…</p>}
  {reports?.length===0&&<section className="panel">Brak zgłoszeń.</section>}
  {reports?.map(report=><section className="panel" key={report.id}>
   <h2>{categories[report.category]}</h2><p><code>{report.url}</code></p>
   <p style={{whiteSpace:'pre-wrap'}}>{report.description}</p>
   <p>{new Date(report.created_at).toLocaleString('pl-PL')} · Kontakt {report.reporter_email??'Nie podano'}</p>
   <form onSubmit={event=>void update(event,report.id)}>
    <label>Stan<select name="status" defaultValue={report.status}>{Object.entries(statuses).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
    <label>Notatka administratora<textarea name="adminNote" rows={3} maxLength={2000} defaultValue={report.admin_note}/></label>
    <button disabled={busy}>{busy?'Zapisywanie…':'Zapisz'}</button>
   </form>
  </section>)}
 </>;
}
