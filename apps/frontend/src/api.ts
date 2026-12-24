const messages:Record<string,string>={
 'RUNTIME_CONFIGURATION_INVALID': 'Sprawdź konfigurację środowiska projektu.',
 'RUNTIME_CONFIGURATION_NOT_FOUND': 'Projekt lub jego konfiguracja są niedostępne.',
 'RUNTIME_CONFIGURATION_PROJECT_STATE': 'Stan projektu nie pozwala teraz zmienić środowiska.',
 'RUNTIME_CONFIGURATION_ACCOUNT_BLOCKED': 'Zablokowane konto nie może uruchamiać ani przebudowywać projektów.',
 'RUNTIME_CONFIGURATION_DRIFT': 'Konfiguracja projektu zmieniła się. Skontaktuj się z administratorem.',
 'RUNTIME_CONFIGURATION_CONFLICT': 'Stan konfiguracji zmienił się. Odśwież panel.',
 'RUNTIME_CONFIGURATION_NEEDS_RECOVERY': 'Poprzednia operacja projektu wymaga sprawdzenia przez administratora.',
 'RUNTIME_CONFIGURATION_PERSISTENCE_UNCERTAIN': 'Nie potwierdzono zapisu środowiska. Dane zachowano; administrator musi sprawdzić stan operacji.',
 'RUNTIME_CONFIGURATION_UNCERTAIN': 'Nie potwierdzono utworzenia środowiska. Dane zachowano; nie ponawiaj operacji przed sprawdzeniem przez administratora.',
 'PROJECT_RUNTIME_POLICY_UNAVAILABLE': 'Środowisko projektu jest chwilowo niedostępne.',
 'PROJECT_PROVISIONING_ACCOUNT_BLOCKED': 'Konto zostało zablokowane podczas tworzenia projektu. Dane zachowano.',
 'PROJECT_PROVISIONING_STATE_CHANGED': 'Projekt nie jest gotowy do tej operacji albo jego stan się zmienił. Odśwież panel.',
 'PROJECT_PROVISIONING_PERSISTENCE_UNCERTAIN': 'Nie potwierdzono zakończenia tworzenia projektu. Dane zachowano; skontaktuj się z administratorem.',

 'SFTP_KEY_INVALID': 'Wklej prawidłowy klucz publiczny SSH w jednej linii.',
 'SFTP_CONFIGURATION_RESTORE_MISMATCH': 'Dane SFTP w kopii są niespójne. Administrator musi sprawdzić konfigurację przed odtworzeniem.',
 'SFTP_CONFIGURATION_INVALID': 'Sprawdź dane konfiguracji SFTP.',
 'SFTP_CONFIGURATION_NOT_FOUND': 'Projekt lub konfiguracja SFTP są niedostępne.',
 'SFTP_CONFIGURATION_CONFLICT': 'Stan konfiguracji SFTP zmienił się. Odśwież panel.',
 'SFTP_CONFIGURATION_ACCOUNT_BLOCKED': 'Zablokowane konto nie może zmieniać konfiguracji SFTP.',
 'SFTP_CONFIGURATION_PROJECT_STATE': 'SFTP wymaga gotowego projektu z kontenerem.',
 'SFTP_CONFIGURATION_SAVED_PORT_REQUIRED': 'Brakuje zapisanego portu SFTP do odtworzenia. Skontaktuj się z administratorem.',
 'SFTP_CONFIGURATION_DRIFT': 'Konfiguracja SFTP wymaga sprawdzenia przez administratora.',
 'SFTP_CONFIGURATION_NEEDS_RECOVERY': 'Poprzednia operacja SFTP wymaga sprawdzenia. Skontaktuj się z administratorem.',
 'SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN': 'Nie potwierdzono zapisu konfiguracji SFTP. Skontaktuj się z administratorem.',
 'SFTP_CONFIGURATION_UNCERTAIN': 'Nie potwierdzono konfiguracji SFTP. Administrator musi sprawdzić stan operacji.',
 'SFTP_POLICY_UNAVAILABLE': 'Środowisko SFTP wymaga sprawdzenia przez administratora.',
 'SFTP_POLICY_DRIFT': 'Środowisko SFTP zmieniło się podczas operacji. Skontaktuj się z administratorem.',
 'SFTP_RUNTIME_UNCONFIRMED': 'Nie potwierdzono bezpiecznego uruchomienia SFTP. Skontaktuj się z administratorem.',

 'WORDPRESS_BUSY': 'Trwa inna instalacja WordPressa. Spróbuj ponownie za 15 sekund.',
 'WORDPRESS_DISABLED': 'Instalacja WordPressa jest wyłączona. Wybierz podstawowy szablon PHP.',
 'WORDPRESS_RUNTIME': 'WordPress wymaga projektu PHP w kontenerze Docker.',
 'WORDPRESS_SPACE': 'Zwolnij miejsce na WordPressa. Potrzeba co najmniej 200 MiB i miejsca na 5000 plików.',
 'WORDPRESS_EMAIL': 'Podaj prawidłowy adres e-mail administratora WordPressa.',
 'WORDPRESS_INSTALL_FAILED': 'Nie udało się zainstalować WordPressa. Sprawdź listę projektów i skontaktuj się z administratorem.',
 'PROJECT_REQUEST_NOT_FOUND': 'Nie znaleziono wniosku.',
 'PROJECT_REQUEST_CONFLICT': 'Masz już aktywny wniosek tego typu.',
 'PROJECT_REQUEST_DAILY_LIMIT': 'Możesz złożyć najwyżej 5 wniosków dziennie.',
 'PROJECT_REQUEST_FINAL': 'Ten wniosek jest już zakończony.',
 'PROJECT_REQUEST_NOT_APPROVED': 'Wniosek nie ma ważnej rezerwacji miejsca.',
 'PROJECT_REQUEST_MISMATCH': 'Projekt nie odpowiada zatwierdzonemu wnioskowi.',
 'PROJECT_REQUEST_LIMIT_CHANGED': 'Limity konta lub platformy zmieniły się. Poproś o ponowne rozpatrzenie wniosku.',
 'PROJECT_REQUEST_INVALID': 'Sprawdź dane wniosku.',
 'NET2FTP_LOGIN_FAILED':'Nieprawidłowy login lub hasło projektu. Jeśli masz kilka projektów, wpisz login/nazwa-subdomeny.',
 'NET2FTP_SESSION_EXPIRED':'Sesja Net2FTP wygasła. Zaloguj się ponownie.',
 'NET2FTP_NOT_RUNNING':'Uruchom projekt PHP i Net2FTP w zakładce SFTP projektu.',
 'NET2FTP_UNAVAILABLE': 'Net2FTP jest wyłączony do zakończenia testów bezpieczeństwa. Korzystaj z menedżera plików lub SFTP.',
 'PASSWORD_BUSY': 'Logowanie jest chwilowo zajęte. Odczekaj chwilę i spróbuj ponownie.',
 'Storage is busy': 'Serwer plików jest chwilowo zajęty. Spróbuj ponownie za chwilę.',
 'File is not UTF-8 text': 'Plik jest binarny lub ma inne kodowanie. Pobierz go i otwórz odpowiednim programem.',
 'Editor file limit is 2 MiB': 'Edytor obsługuje pliki do 2 MiB. Większy plik możesz pobrać i edytować lokalnie.',
 'SUPPORT_STORAGE_QUOTA': 'Osiągnięto limit wiadomości pomocy. Skontaktuj się z administratorem przez e-mail.',
 'REPORT_CAPACITY_REACHED': 'Formularz zgłoszeń jest chwilowo niedostępny. Napisz do administratora na lekse2122@gmail.com.',
 'RATE_LIMIT': 'Wykonano wiele żądań. Odczekaj chwilę i spróbuj ponownie.',
 'Request failed': 'Nie udało się wykonać operacji. Spróbuj ponownie.',
 'REPORT_SITE_NOT_FOUND': 'Podany adres nie należy do projektu hostowanego na tej platformie.',
 'UPLOAD_BUSY': 'Trwa duże przesyłanie plików. Spróbuj ponownie za chwilę.',
 'Platform is busy': 'Platforma jest zajęta. Spróbuj ponownie za chwilę.',
 'Project quota reached': 'Osiągnięto limit projektów.',
 'Account disk quota reached': 'Wspólny dysk konta jest pełny. Zwolnij miejsce lub skontaktuj się z administratorem.',
 'Account storage quota reached': 'Cała przestrzeń konta jest już przydzielona istniejącym projektom. Skontaktuj się z administratorem, aby bezpiecznie zmienić ich przydział.',
 'Global running project limit reached': 'Osiągnięto limit uruchomionych projektów.',
 'Database quota reached': 'Osiągnięto limit baz danych.',
 'Active project storage budget reached': 'Wyczerpano miejsce przeznaczone na aktywne projekty.',
 'Insufficient free space on the host': 'Na serwerze brakuje wolnego miejsca. Skontaktuj się z administratorem.',
 'Name already in use': 'Ta nazwa jest już zajęta.',
 'Sign in required': 'Zaloguj się, aby kontynuować.',
 'Project not found': 'Projekt jest niedostępny lub nie masz do niego dostępu.',
 'SCHOOL_PROVIDER_UNAVAILABLE': 'Logowanie Microsoft jest chwilowo niedostępne.',
 'SCHOOL_LINK_INVALID': 'Sprawdź dane istniejącego konta Zawertun Host lub skontaktuj się z administratorem.',
 'SCHOOL_EMAIL_REQUIRED': 'Użyj adresu w szkolnej domenie zstigliwicepl.onmicrosoft.com.',
 'SCHOOL_MICROSOFT_REQUIRED': 'Zaloguj się przy użyciu konta szkolnego Microsoft.',
 'Invalid credentials': 'Nieprawidłowy login lub hasło.',
 'ADMIN_TOTP_REQUIRED': 'Wpisz kod z aplikacji uwierzytelniającej.',
 'ADMIN_TOTP_INVALID': 'Kod jest nieprawidłowy, wykorzystany lub wygasł.',
 'ADMIN_TOTP_SETUP_REQUIRED': 'Administrator musi skonfigurować uwierzytelnianie dwuskładnikowe na serwerze.',
 'SCHOOL_ADMIN_AUTH_EXPIRED': 'Sesja administratora wygasła. Zaloguj się ponownie kontem szkolnym.',
 'PASSWORD_EMAIL_UNAVAILABLE': 'Odzyskiwanie hasła przez e-mail jest chwilowo niedostępne.',
 'PASSWORD_RESET_INVALID': 'Link jest nieprawidłowy lub wygasł. Poproś o nowy.',
 'SESSION_NOT_FOUND': 'Ta sesja jest już zakończona.',
 'Registration closed': 'Rejestracja jest obecnie zamknięta.',
 'EMAIL_NOT_VERIFIED': 'Potwierdź adres e-mail, korzystając z linku wysłanego po rejestracji.',
 'EMAIL_VERIFICATION_UNAVAILABLE': 'Wysyłka potwierdzeń e-mail nie jest jeszcze skonfigurowana.',
 'EMAIL_DELIVERY_FAILED': 'Nie udało się wysłać wiadomości. Spróbuj ponownie za chwilę.',
 'EMAIL_VERIFICATION_LINK_INVALID': 'Link jest nieprawidłowy lub wygasł. Poproś o nowy.',
 'TERMS_ACCEPTANCE_REQUIRED': 'Przeczytaj zasady korzystania i zaznacz zgodę przed rejestracją.',
 'PROJECT_SLUG_BLOCKED': 'Ta nazwa projektu jest niedozwolona. Wybierz inną, neutralną nazwę.',
 'Invalid input': 'Sprawdź wpisane dane.',
 'ACCOUNT_CONFIRMATION_MISMATCH': 'Wpisana nazwa użytkownika jest nieprawidłowa.',
 'ACCOUNT_PASSWORD_INVALID': 'Podane hasło jest nieprawidłowe.',
 'LAST_ADMIN_ACCOUNT': 'Nie można wyłączyć ani zablokować ostatniego aktywnego administratora.',
 'Administrator accounts cannot be banned': 'Kont administratorów nie można zablokować.',
 'NETWORK': 'Nie można połączyć się z serwerem. Sprawdź połączenie i spróbuj ponownie.',
 'INVALID_RESPONSE': 'Serwer jest chwilowo niedostępny. Spróbuj ponownie za chwilę.',
};

export function humanError(error:any):string{
 if(error?.code==='WORDPRESS_SPACE')return messages.WORDPRESS_SPACE;
 if(error?.status===507)return 'Brakuje miejsca na zapis danych. Sprawdź wykorzystanie dysku konta lub skontaktuj się z administratorem.';
 const code=String(error?.code||error?.message||'');
 if(code==='PROJECT_REQUEST_DAILY_LIMIT')return messages[code];
 if(error?.status===429||/rate.?limit|too many requests/i.test(code))return messages.RATE_LIMIT;
 return messages[code]??'Nie udało się wykonać operacji. Spróbuj ponownie.';
}

export async function api(path:string,method='GET',body?:unknown){
 let response:Response;
 try{
  response=await fetch('/api'+path,{
   method,
   headers:body?{'Content-Type':'application/json'}:{},
   body:body?JSON.stringify(body):undefined,
   signal:AbortSignal.timeout(120000),
  });
 }catch{
  throw Object.assign(new Error(messages.NETWORK),{code:'NETWORK'});
 }
 let result:any;
 try{result=await response.json();}
 catch{throw Object.assign(new Error(messages.INVALID_RESPONSE),{code:'INVALID_RESPONSE'});}
 if(!response.ok){
  const code=typeof result.error==='string'?result.error:'Request failed';
  const error=Object.assign(new Error(humanError({code,status:response.status})),{code,status:response.status});
  throw error;
 }
 return result;
}
