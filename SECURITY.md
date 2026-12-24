## WordPress template

Keep `WORDPRESS_ENABLED=false` outside the pilot until the update and
rollback procedure for existing sites has been exercised. The ZIP is pinned
by SHA-256. A changed upstream file requires a separately reviewed pin.
Only the approved base PHP image with the template label can run the
fixed installer through the broker. Its input uses non-TTY stdin.
The student chooses a separate password and an email stored in WordPress.
The project owns its DB credential in wp-config.php. File editors and shell
users must be trusted with that credential. The nginx policy blocks HTTP
access to the config and PHP execution under wp-content/uploads.
A tenant can change application code. Container, network and filesystem
isolation remain mandatory. See [operator notes](docs/WORDPRESS.md).

## Net2FTP standalone test boundary

The separate project password does not create a hosting account or a panel
session. Only the authenticated owner can issue or revoke it. Keep
`NET2FTP_ENABLED=false` outside a disposable lab. Never enable the disposable
stack override on a live installation. The local browser test exercises
the upstream PHP client with synthetic data and a loopback SFTP service.
It does not certify tenant isolation on Docker. See [Net2FTP](docs/NET2FTP.md).

## Ubuntu broker deployment

Run maintenance from a separately verified root-only kit. Keep its original
and candidate hashes outside the installation. Broker replacement requires
offline writers, the backup and storage locks, no pending image journal
and the exact pinned source configuration. The command accepts no arbitrary
destination. Never remove the retained original or weaken filesystem
protections to force an exchange. See docs/SHARED_ACCOUNT_STORAGE.md.

# Bezpieczeństwo ZSTI Host

## Izolacja fazy PostgreSQL

Pakiet serwisowy musi należeć do root. Zachowaj prawa 0700 katalogu
nadrzędnego. Gniazdo bazy pozwala na lokalne połączenie z klienta
DynamicUser i znajduje się za prywatnym katalogiem root w /run. Nie
udostępniaj ścieżki przez inne bind mounty. PostgreSQL pracuje jako UID
70 w odrębnym katalogu głównym z wyłączonym TCP. Klient dostaje osobny
widok gniazda bez danych bazy i bez pliku środowiska aplikacji.
Zablokowany start Docker i brokera, prawidłowy identyfikator klastra
oraz czyste zamknięcie są wymagane niezależnie od sum kontrolnych.

## Przerwanie zmiany limitu dysku

Przed wycofaniem częściowo opublikowanych obrazów wykonaj verify-source
w izolowanej bazie przy zablokowanym zapisie. Wymagaj pełnego planu,
zgodnego stanu wszystkich kont i braku obu znaczników transakcji.
Sama suma kontrolna nie potwierdza aktualności kontroli SQL.
Procedurę opisuje [instrukcja migracji](docs/SHARED_ACCOUNT_STORAGE.md#anulowanie-przed-sql-apply).
## Procesy w tle — 14 grudnia 2026

Przed zatrzymaniem PHP eksperymentalny menedżer sprawdza także procesy
pozostałe po zakończeniu sesji Docker exec. Nieznany układ procesów
wstrzymuje operację. Nazwy procesów nie stanowią dowodu tożsamości.
Kontrola jest chwilowa i nie zastępuje rejestru aktywności, obsługi
awarii ani wyłączności zarządzania kontenerami. Zmiana obrazu wymaga
ponownej weryfikacji [profilu procesów](docs/RUNTIME_EXECUTABLE.md#background-processes-before-a-php-stop).

## Diagnostyka po awarii menedżera — 14 grudnia 2026

Po przerwaniu odtwarzania nowy proces może sprawdzić istniejący znacznik
i ponownie odczytać stan. Nie uzyskuje prawa do usunięcia znacznika.
Zmiana właściciela, blokady konta lub wersji intencji podczas inspekcji
powoduje odmowę przy końcowej weryfikacji SQL. Aktywna sesja Docker exec
wstrzymuje zatrzymanie kontenera. Brak takich sesji nie dowodzi zakończenia
zadań w tle. Dalsze ograniczenia opisuje [procedura odzyskiwania](docs/RUNTIME_EXECUTABLE.md#fenced-restart-diagnostics).

## Terminal zarządzany przez Rust w środowisku testowym — 14 grudnia 2026

Prywatne gniazdo Unix sprawdza UID klienta. Jednorazowe uprawnienie do
sesji jest powiązane z projektem i właścicielem. Proces działa jako
1000:1000 w katalogu /var/www/html. Po zerwaniu połączenia menedżer
sprawdza identyfikatory kontenera i procesu oraz kod zakończenia.
Przy braku potwierdzenia po 60 sekundach blokada pozostaje aktywna.
Nie wolno wtedy wymuszać przejęcia zarządzania ani usuwać blokady
na podstawie samego upływu czasu.

Stan sesji jest przechowywany w pamięci. Przed wdrożeniem trzeba sprawdzić
odtwarzanie po awarii, uwzględnić procesy potomne i odebrać backendowi
bezpośredni dostęp do Dockera po przeniesieniu wszystkich operacji.
Test na współdzielonym hoście CI nie potwierdza rozdzielenia uprawnień
usług na docelowym serwerze.

## Ocena kwoty i powiadomienia reader — 12 grudnia 2026

Offline assessment nie jest migratorem ani pozwoleniem na shrink. Otwiera tylko
istniejące root-owned single-link0600 locks przez chronione katalogi i NOFOLLOW,
nie tworzy journal ani obrazów i nie zmienia kwot. Wymaga osobnego sprawdzenia
backup, kopii, quiescence wszystkich namespaces oraz rollback przed publikacją.
Aktualizacja defaults512MiB/160GiB nie zmienia istniejących obrazów lub sekretów.
Experimental Rust reader kończy pracę po utracie metadata watch; hosted test
wymaga dodatniego kodu błędu i usunięcia socketa. Świeże per-file kontrole stanu,
generacji i bind identity oraz production gate pozostają obowiązkowe.


## Crash fence — 7 grudnia 2026

Zwolnienie flock nie dowodzi zakończenia operacji Docker ani sesji użytkowników. Nowy marker pozostaje po crash i zwykłym exit; istniejący marker nigdy nie jest nadpisywany ani automatycznie usuwany. Clear wymaga niezależnej kontroli wszystkich operacji i zachowanej wyłączności writera. Marker nie jest host attestation ani trwałym rejestrem aktywnych sesji. Legacy broker nie jest jeszcze zintegrowany z tym mechanizmem; rollback do starszego executable nie może omijać recovery.


## Approved PHP guard — 7 grudnia 2026

Approved source nie ma fallback do legacy obserwacji; brak/pending/uncertain wymaga recovery. Świeże admission porównuje generation i pełną recipe, sprawdza bieżący owner/eligibility/desired i ogranicza współbieżność oraz czas DB. Nie przyznaje runtime uprawnień samym odczytem i nie zastępuje niezależnego full-fleet verifier, host attestation ani pojedynczego writera. Same historyczne restore/start flags nie umożliwiają wake zatrzymanego projektu.


## Runtime provisioning i rollback — 7 grudnia 2026

Niepewny wynik Docker/commit nie jest dowodem braku kontenera. Pending/uncertain oraz przerwane tworzenie wymagają niezależnej kontroli rzeczywistego stanu przed retry/cleanup. Nie uruchamiać starszego backendu z automatycznym startup cleanup, dopóki takie projekty nie zostały bezpiecznie uzgodnione. Zachować nowe tabele podczas rollback; nie kasować zapisów ani danych, aby ominąć blokadę. Wymagane: quiescence jedynego writera, zweryfikowany backup, kontrola stanu i test odtworzenia na staging.

Obraz przypinany jest do osobno zatwierdzonego ID; broker ponownie sprawdza tag w serializowanej bramce mutacji. Docker API jest negocjowane w ograniczonym zakresie i jawnie przypinane na przewodzie. Nie jest to dowód gotowości hosta ani zgoda na produkcyjny cutover.


## Utrata połączenia nie kończy aktywności — 6 grudnia 2026

Activity Book jest własnością coordinatora i supervisora. Start jest atomowy względem równoległego Complete/expiry, a przyjęte zadanie przeżywa anulowanie HTTP. Tylko unused Reserved może wygasnąć; Active/Starting/ambiguous Failed pozostają do potwierdzonego zakończenia lub niezależnego recovery. Prywatny klient musi utrzymywać operację aż do końca upstream także po rozłączeniu użytkownika. Token nie jest autoryzacją: każda ścieżka nadal wymaga kernel peer UID i zgodności project/owner. Brak trwałego client-side recovery tokenów oznacza fail-closed utrzymanie aktywności po crash backendu, nie gotową automatyczną obsługę utraconych sesji.

## Granica prywatnego Runtime API — 6 grudnia 2026

Private desired-state API wymaga kernel SO_PEERCRED UID z rzeczywistego Unix listenera; bez wymaganej informacji połączenia odmawia obsługi. Nie ufa nagłówkom UID. Backend nadal autoryzuje actor/project/owner przez istniejące Entra/session/permissions, a Rust coordinator sprawdza odzyskane owner registry oraz trwałą wersję CAS. Brak wake endpoint chroni przed przedwczesnym zwalnianiem zdalnych leases. CI executable writer dopuszcza wyłącznie jawnie przypięty, oznaczony i początkowo zatrzymany disposable PHP fixture oraz lokalny socket nazwanej testowej bazy. Nie jest to flaga zezwalająca na production handoff.

## PHP launch policy — 6 grudnia 2026

Sam immutable image ID nie wystarcza do bezpiecznego przejęcia kontenera: Entrypoint, Cmd i Env mogą być nadpisane przy tworzeniu. Walidator PHP wymaga ich zgodności z niezależnie zatwierdzonymi wartościami, odrzuca zduplikowane/malformed zmienne i nieznane dodatki. Kolejność argumentów polecenia ma znaczenie; kolejność poprawnych unikalnych zmiennych nie ma. SQLx źródło nie uznaje Docker metadata za źródło polityki obrazu/sieci i nie wykonuje bootstrap. Nie zastępuje to host attestation ani przekazania wyłącznego writera.

## Native SFTP audit w istniejącym Rust executable — 6 grudnia 2026

Dodano opt-in --audit-native-sftp do zawertun-runtime-inspector: rzeczywisty bounded SQLx read-only/repeatable-read snapshot prywatnej konfiguracji, dwa pełne Docker discovery i ponowna walidacja całej konfiguracji PostgreSQL. Klucz/komenda/Env oczekiwane pochodzą z bazy i osobno zatwierdzonego immutable image ID, nie z badanego kontenera. Brak private policy, pending/uncertain, drift, nil UUID, podwójne porty/IDs i running zablokowanego konta powodują odmowę. Współdzielone walidatory zachowują ścisłe wymagania sieci/volume i RestartPolicy=no; legacy unless-stopped nie jest automatycznie poprawiane.

To jednorazowa diagnostyka AppArmor, bez nowego daemona, socketu publicznego i Docker/DB mutacji. Sukces podaje tylko liczniki oraz writer_ready=false/host_attestation=false; nie tworzy VerifiedFleet. SELinux MCS wymaga niezależnego źródła polityki i ten tryb go jeszcze nie obsługuje. Lokalnie fmt/Clippy workspace-all-targets,14 testów audit i14 companion profile passed. CI47685055678 oraz47685060615 dla c74d2ec zakończyły się success po18 jobs. Rust workspace241passed +1 jawnie ignored external-Docker test; osobny realny Docker test oraz3 testy PostgreSQL przeszły. Rzeczywisty executable przeszedł5 kolejnych pozytywnych auditów jawnie przypiętej konfiguracji oraz odmowy restart/key/uncertain; zachowano SSH/chroot/key-rotation/restore testy. Poprawiono realnie wykryte różnice: daemon volume Mode=z (wyłącznie AppArmor bez SELinux labels), nieprzypięty initial port pozostaje odmową, Mounts metadata porównywane bez zależności od kolejności po walidacji obu snapshotów. Nie osłabiono SELinux, kontroli source/permissions ani fixed-port invariant. Nie uruchomiono nic na production. Instrukcja i granice: docs/NATIVE_SFTP_AUDIT.md.


## Admission po odtworzeniu — 6 grudnia 2026

Generator Caddy korzysta teraz z aktualnego join projects/users i nie publikuje routingu kont disabled/banned; dotyczy to również bezpośrednich ścieżek PHP omijających backend. Zmiana obowiązuje po zwykłym zweryfikowanym reload, nie usuwa automatycznie starego pliku konfiguracji. Naprawiono rzeczywistą ścieżkę restoreRuntime: snapshot state=running nie wystarcza do ponownego uruchomienia app/SFTP. Przed każdym startem sprawdzany jest aktualny właściciel, disabled/ban, runtime/mode i ręczne zatrzymanie. Blokady user→project pozostają do zakończenia callback start w wyłącznym trybie operator restore; nie zmienia się danych/quota/desired state, niedostępne konta pozostają zatrzymane. Utrata połączenia, globalny PostgreSQL transaction_timeout, kill procesu lub niepewny wynik brokera wymagają przerwania restore i niezależnego reconciliation; best-effort stop nie dowodzi quiescence. Nie jest to atomowa transakcja Docker/PostgreSQL ani pełny restore acceptance.

Lokalnie backend164/164 i TypeScript passed; dodano PostgreSQL fixture z dwoma pools, blokadą konta w trakcie start, drift właściciela/typu, expired/permanent ban, manual stop i lock timeout. CI47682116168 dla4f608e9 zakończył się success we wszystkich18 jobs, w tym nowy rzeczywisty PostgreSQL admission/routing fixture, Docker/SFTP, Rust, browser i dependency audits. Pierwszy route fixture CI47681961310 wykrył Result subclass zamiast plain array; poprawiono źródło bez osłabiania negatywnej asercji. Źródła zapisano w Git bundle; production bez zmian. Następny krok trusted inventory wymaga spójnego SQLx snapshot i pełnej polityki PHP/companion; istniejącego wymogu RestartPolicy=no nie wolno obniżyć dla legacy unless-stopped.


## Node writer drain — 6 grudnia 2026

Rzeczywisty broker zamyka admission przy SIGTERM/SIGINT i czeka na przyjęte handlers, kolejkę, pełne odpowiedzi Docker i upgraded sockets. Oddzielny rejestr exec nie znika po zamknięciu terminala; drain wymaga niezależnego Running=false. Timeout/przedwczesne zakończenie mutacji lub niepotwierdzony stan exec pozostawia sticky uncertainty i proces z flock zamiast deklarować bezpieczne zakończenie. Wprowadzono atomowe rezerwowanie limitu256 exec oraz epoch chroniący nowszy start przed opóźnionym inspect. Osobny znacznik start/transport blokuje usunięcie exec również podczas dispatch; zakończenie odpowiedzi ponownie zmienia epoch i wymaga świeżego inspect. Polling exec występuje tylko podczas shutdown albo ograniczonego odzyskiwania pełnego limitu.

Lokalnie36/36 testy brokera, w tym13 nowych regresji Unix HTTP/upgrade/concurrency, syntax i diff checks passed. Docker lab potwierdził prawdziwy idle SIGTERM exit0 i ponowne przejęcie lease. CI47678982431 dla f59c99c zakończył się success we wszystkich17 jobs; zachowano rzeczywisty SFTP i SIGKILL test. Wszystkie13 regresji drain przeszły także10 powtórzeń lokalnie. Nie jest to pełne handoff ani host attestation: SIGKILL/Docker stop timeout może wymusić zakończenie; niezależne recovery, restart policies, inventory oraz HTTP/SFTP/background leases nadal blokują uruchomienie Rust writera. Nie zmieniano production.


## Trwała konfiguracja native SFTP — 6 grudnia 2026

Dodano prywatną tabelę desired/applied SFTP z generation fence, blokadami user→project→configuration i atomowym zapisem portu. Rzeczywisty workflow zapisuje zamiar przed Docker, sprawdza niezależnie zatwierdzony obraz/sieć oraz nie usuwa kontenera po niepewnym commit. Nie odtwarza zaufanej konfiguracji z Docker Env. Uzupełniono ograniczony broker o read-only ID obrazu i filtrowane parametry skonfigurowanej sieci SFTP. Ponowne sprawdzenie blokady konta przy finalizacji zapobiega zatwierdzeniu startu po cofnięciu uprawnień; operator restore pozostaje zapisanym osobno trybem tworzenia zatrzymanego kontenera.

Lokalnie: backend162/162, broker23/23, TypeScript backend/frontend i bash syntax OK. Dodano rzeczywisty PostgreSQL concurrency fixture i disposable Docker/SSH test transferu, chroot, rotacji kluczy, zachowania plików/host key i stopped restore. CI47673169615 dla d582b86 zakończył się success we wszystkich17 jobs, w tym rzeczywisty transfer SSH, odmowa obcego/starego klucza, chroot, rotacja, zachowanie plików/host key/portu i wznowienie stopped restore. Pierwszy CI47672944151 zachowano jako failure: przed provisioningiem odrzucił niebezpieczne ancestry /opt GitHub runnera; jednorazowa VM teraz hardenuje /opt przed testem, bez osłabiania kontroli. Nie jest to pełny backup/restore ani test 300 witryn. Rust executable nadal read-only; trusted fleet collector i pełne quiescence/lease handoff pozostają blokadami. Nie zmieniano production.


## Shared runtime writer protocol — 2026-12-06

Writer-directory overrides must have trusted, nonreplaceable ancestors as well as a private leaf. The default private named volume provides this boundary; a leaf mode check alone is not protection against an untrusted parent.

The shared launcher verifies owner-only directory/file metadata, rejects symlink/hardlink resources, rechecks opened inode after nonblocking flock, and preserves the descriptor through Node lifetime. The Node main guard checks descriptor identity; it is not independent proof of flock ownership. Privileged operators must not bypass the image entrypoint or configure distinct lock directories. Old images do not cooperate. SIGKILL releases the kernel lease but does not establish Docker/session quiescence. No automatic live handoff or production activation is authorized by this change.


## Idle supervisor / durable commands — 2026-12-06

Command uncertainty fences now cover background idle and manual-drain workers as well as wake/lease admission. Candidate checks alone are insufficient: worker acceptance is fenced atomically under the same intent gate. CommandFenced is distinct from Busy and runtime failure; aggregate deferred counts do not hide other stop errors. The sole supervisor API uses verified registry identities and does not expose a manual-command bypass. Legacy writer/privileged handoff and independent recovery quiescence are still required.


## Durable runtime commands — 2026-12-06

Manual command actors still require independent backend authorization; these library methods grant no public access. DurableCommands must be the sole manual desired-state writer. PostgreSQL commits are never inferred from caller timeouts. Missing projects/intents, legacy drift, invalid source responses, DB ambiguity or failed application close project admissions. Old queued wakes are fenced before persistence; already accepted operations and live leases drain normally. Do not retain raw controller/manual-writer bypasses or reset uncertainty without independent DB/runtime quiescence.


## Runtime startup integration — 2026-12-04

Composed startup prevents accidental omission of running companion reservations or mismatch of recovery targets and pinned Docker IDs. The writer lock must be acquired before fresh inventory and retained across preparation; cooperative locking cannot stop legacy writers or Docker restart policies. Stopped companions have no admission path in this controller. Classified ResourceDenied/Busy is valid only before privileged mutation; uncertain errors still keep lifecycle/resources conservative.


## Project reservations and runtime inventory (2026-12-04)

Request mutations use existing authenticated/CSRF/admin-TOTP middleware, server role checks, bounded input/rates and an advisory transaction lock shared with project creation. Reservation ownership/type/name are validated; fulfilled retries cannot provision a second project. Cleanup failure keeps capacity charged. Approval cannot override physical or account budgets. Notification reads are owner scoped. New runtime discovery grants no mutation authority; independently trusted policies and complete fleet verification are required. No claim is made that metadata validation proves kernel or host firewall isolation.


## Code-only release packages — 4 grudnia 2026

Dodano create/verify dla deterministycznego archiwum kodu z niezmiennego commitu i SHA-256 każdego pliku. Odczyt pochodzi z Git objects, nie z working tree; .env, live data/backups, caches, dependencies i historyczne versions są wyłączone. Verifier czyta nagłówki po512B i payload strumieniowo; odrzuca links/PAX/GNU/traversal, duplikaty, uszkodzenia i dodatkowe gzip/tar dane przed ich użyciem.13 testów offline przechodzi; pełny Python suite67 passed. CI dodatkowo buduje i sprawdza realny pakiet repozytorium. To integralność/provenance, nie podpis wydawcy; wymagany jest zaufany expected-sha256. Brak extract/deploy/rollback i brak zmian serwera.

## Fail-closed installer rollback — 4 grudnia 2026

Usunięto ryzyko zdjęcia firewall guards przy istniejącym managed runtime. Automatyczny host-config rollback jest ograniczony do przygotowania hosta PRZED próbą startu platformy. Start zapisuje marker przez bezpieczne deskryptory i fsync pliku/katalogu przed Docker/systemd. Po próbie startu, nieznanej fazie, obecności writer/managed/restartable containers lub niepewnym Docker inventory rollback odmawia przed zmianami. Nie usuwa kontenerów użytkowników.21 sandboxcases i istniejące testy Ubuntu przeszły; dodano je do CI. To nie jest pełny rollback aplikacji/bazy; nie testowano go na produkcji.

## Staged runtime recovery — 4 grudnia 2026

RecoveryPlan sprawdza pełną, stronicowaną listę intents PostgreSQL względem niezależnie zweryfikowanego inventory PHP, następnie odtwarza stan przez inspekcje Docker. Limity rozmiaru/cursorów i timeouty są obowiązkowe; błąd nie ujawnia częściowego controller i nie wykonuje start/stop/zapisówDB. Zablokowane konto otrzymuje lokalny ManualStopped bez nadpisywania trwałego intent. Wynik PendingRecovery nie udostępnia controller przed jawnym activate_after_quiescence: sesje przeżywające restart managera wymagają niezależnego wygaszenia/odtworzenia.11 nowych testów; lokalny Rust workspace169 passed,1ignored Docker opt-in. Rozszerzono też jawny test PostgreSQL o recovery; jego realny wynik wymaga osobnego joba CI. Pełny executable/collector/handoff nadal nie jest gotowy.

## Domknięcie ręcznego stop — 4 grudnia 2026

Supervisor rozróżnia idle sleep i dokończenie istniejącego manual stop. Po opróżnieniu HTTP/SFTP/terminal/background leases dokańcza stop bez czekania600s i bez ponownego narzucania starego desired state. Nowe wake pozostają zabronione do jawnego enable; nowszy enable nie jest cofany przez zaległy drain. Zatrzymanie już przyjęte do wykonania zachowuje blokady po timeout; enable jest kolejkowany za operacją. Dodano3 regresje, dotychczasowe testy zachowano. Biblioteka nie jest jeszcze aktywowana na serwerze.

## Idle supervisor — 4 grudnia 2026

Opcjonalna biblioteka uruchamia pojedynczy bounded round-robin sweep; domyślnie32 wpisy co30s, próg idle600s, oczekiwanie stop do30s. Niedawne/manual-stopped/sleeping/unknown i projekty z HTTP/SFTP/terminal/background lease są pomijane bez Docker. Controller ponownie sprawdza aktywność przed mutacją. Missed ticks są pomijane; timeout/shutdown nie anuluje przyjętego stop ani nie zwalnia jego WriterLock/slotu/budżetu.10 regresji przechodzi; pełny workspace i CI opisuje raport docs/test-results/idle-supervisor-2026-12-04.md.

Supervisor nie jest uruchomiony w executable/production. Korzysta z niezmiennego zaufanego inventory PHP: dodanie projektu wymaga kontrolowanego odświeżenia tego snapshotu. Próg600s nie jest gwarancją stop dokładnie w600. sekundzie: opóźnienie obejmuje ceil(N/batch)×interval i bounded waits. Pełny gateway i rzeczywiste leases wszystkich operacji, security inventory, DB/runtime handoff i realne Docker tests nadal są wymagane.

## PHP / network adoption checks — 4 grudnia 2026

Dodano czyste walidatory konfiguracji PHP i sieci: przypięty image/network ID, użytkownik1000:1000, read-only rootfs, CapDrop ALL/no-new-privileges, prywatne namespaces, brak devices/host portów, bezpieczne bind/tmpfs i baseline masked/readonly paths, zaufany profil AppArmor lub etykiety SELinux, rotacja logów. Restart policy musi być `no`; stare `unless-stopped` wymaga jawnego handoff, bez automatycznej zmiany danych/usług. Topologia sieci jest dokładna i uwzględnia brak endpoint śpiącego projektu.

19 nowych regresji oraz144 testy całego Rust workspace, fmt i Clippy przeszły. To syntetyczne Docker inspect, nie test izolacji kernela. Walidatory nie są jeszcze podłączone do startup executable; pełne inventory, rzeczywiste fixtures Docker/LSM, efektywne cgroups/seccomp, izolacja host gateway i wyłączny writer nadal blokują aktywację. Szczegóły: docs/test-results/runtime-configuration-2026-12-04.md.

## Immutable Docker targets — 4 grudnia 2026

BollardOperations otrzymuje niezmienny bounded registry project/owner→pełny container ID z zaufanego inventory. Inspect/start/stop adresują wyłącznie ID. Inspekcja odmawia przy zmianie ID/name/labels/state, a nieznany projekt lub obcy właściciel nie powoduje zapytania do Dockera. Cztery testy przez lokalny fake-Docker Unix socket sprawdzają rzeczywiste ścieżki Bollard i odmowy. To test protokołu, nie prawdziwego demona ani izolacji kontenerów. Pełny security inventory i przekazanie wyłącznego prawa zapisu nadal blokują aktywację.

## Docker resource profiles — 4 grudnia 2026

Dodano czysty verifier resource profile: exact project/owner/name/labels, immutable 64-hex container ID, rzeczywiste dodatnie Memory/NanoCpus/PidsLimit poniżej zaufanych ceilings, swap równy RAM oraz jednoznaczny stan. MilliCPU jest zaokrąglane w górę bez overflow. Stare projekty nie otrzymują milcząco nowych defaults; inventory musi używać faktycznych limitów.

To nie jest pełny security inventory ani aktywny writer. Nadal wymagane są sprawdzenia mountów, sieci, capabilities/seccomp, efektywnych cgroups, restart policy, kompletności listy oraz wyłączny handoff. BollardOperations używa teraz przypiętego immutable ID; nie uznaje samego resource profile za pełny security inventory. Nie włączono nowego runtime i nie zmieniono serwera.

## Korekta po CI — 4 grudnia 2026

CI `47242869771` ujawnił nową advisory GHSA-hrxw-jjj6-2g2j obejmującą także DOMPurify 3.4.18. Poprzedni wynik audytu był pomiarem w czasie, nie gwarancją braku późniejszych advisories. Sanitizer zaktualizowano do 3.5.1, a Vite do 7.3.8; verifier nadal odrzuca stare prebuilt Monaco i sprawdza emitted ESM. Naprawiono synchronizację testu przełączania modeli edytora. Pełny npm audit: 0 findings; production build i verifier przeszły. Nie wyłączono testów ani progów audytu.

ZSTI Host uruchamia kod użytkowników, dlatego odbiór granic uprawnień jest warunkiem wydania. Lista aktywnych ustaleń i priorytetów znajduje się w `AUDIT.md` oraz `ROADMAP.md`.

## Zgłaszanie problemów

Zgłoszenia prywatne kieruj do operatora projektu pod istniejący adres `lekse2122@gmail.com`. Opisz wersję, warunki odtworzenia i wpływ. Nie wysyłaj danych uczniów, kluczy, tokenów sesji ani zawartości środowiska. Operator powinien uzgodnić ze szkołą docelowy kontakt techniczny i ścieżkę eskalacji.

## Granice systemu

- Sesje są tokenami losowymi z hashem w PostgreSQL, cookie Secure/HttpOnly/SameSite. Zmiana hasła lub powiązanie istniejącego konta odwołuje wcześniejsze sesje.
- Nowe szkolne logowanie sprawdza tenant, podpisy OIDC i członkostwo. Administrator korzysta z osobnego lokalnego wejścia z TOTP.
- Backend nie ma Docker Socket. Ograniczony runtime kontroluje szablony kontenerów, montowania, sieci, exec oraz pamięć hosta.
- Projekt ma odrębny obraz ext4, bind mount oraz limity pamięci, CPU, procesów i logów. Broker blokuje ścieżki bezwzględne, przejścia `..`, symlinki w ścieżkach i specjalne pliki.
- ZIP jest ograniczony liczbą wpisów, wielkością pliku i rozmiarem po rozpakowaniu. Upload zapisuje plik tymczasowy i wykonuje atomowe przemianowanie.
- Zapytania SQL korzystają z parametrów, a identyfikatory baz z mechanizmu escapowania sterownika.
- Odmowy dostępu do obcych projektów, wsparcia i terminala są sprawdzane na serwerze. Czat użytkowników i połączenia zostały usunięte z API oraz panelu. Istniejące dane pozostają objęte kopiami i wymagają uzgodnionej retencji.
- Instalator RHEL wymaga SELinux Enforcing, cgroups v2 i dodatkowej izolacji mostów projektów. Zakres faktycznie odebrany w VM jest raportowany w STATUS.
- Terminal projektu działa jako UID/GID 1000. Runtime projektu ma `CapDrop=ALL` bez dodatkowych capabilities; instalowanie pakietów przechodzi przez ograniczony builder.
- Nowe archiwa są przypisane do właściciela i mają osobny budżet konta. Stare archiwa bez metadanych nie są automatycznie przypisywane ani usuwane przez mechanizm budżetu.

## Sekrety i kopie

Chronione środowisko ma prawa 0600. Klucz ENCRYPTION_KEY musi być zachowany razem z dumpem bazy, ponieważ szyfruje hasła baz projektów i klucze TOTP. Sekret Entra może być przekazany plikiem z katalogu `data/platform-secrets`. Kopie obejmują materiał uwierzytelniający i wymagają szyfrowania przy przenoszeniu i składowaniu poza serwerem.

Sekret Entra przesłany w rozmowie należy unieważnić przed rzeczywistym użyciem. W tej gałęzi przechowywane są wyłącznie identyfikatory publiczne i przykładowe dane testowe.

## Odbiór przed publikacją

Sprawdź izolację dwóch użytkowników, rzeczywiste limity, awarię usług, restart hosta i pełne odtworzenie. Pełny test szkolnego OAuth wymaga administratora aplikacji, konta testowego, grupy uczniów i nowego poświadczenia. Wyniki lokalnego JWKS i PostgreSQL opisują zachowanie kodu, a odbiór rzeczywistego dostawcy należy zapisać osobno.

Aktualizacja zależności npm usuwa wykryte podatności z locków. Oddzielny skan obrazów systemowych i vendored net2ftp nadal wymaga weryfikacji. Wspólne miejsce MariaDB i rzeczywista izolacja runtime pozostają objęte pracami do odbioru. Duże uploady mają osobne ograniczenie współbieżności, timeout odbioru oraz limity rozmiaru. Pomoc ma limit miejsca na konto.

Przed publikacją trzeba potwierdzić anty-spoofing adresu klienta na całej ścieżce Cloudflare Tunnel → Caddy → backend. Samoobsługowe usunięcie konta Entra wymaga świeżego re-auth Microsoft; do czasu wdrożenia obowiązuje audytowana obsługa operatora, bez żądania hasła szkolnego.

Nie ujawniaj luk z danymi użytkowników w publicznych issues.
# Eksperymentalny Rust core

Kandydat statycznego odczytu nie implementuje autoryzacji ani innych operacji brokera; jego gniazdo może służyć wyłącznie izolowanym próbom. Nie zastępuje produkcyjnego storage. `openat2` i brak hardlinków są jedynie elementami obrony; wybór właściwego zaufanego katalogu projektu i kontrola dostępu pozostają obowiązkiem integracji. Scheduler ogranicza obecnie384 callerów globalnie i64 na projekt, także duplikaty. Gateway musi osobno ograniczyć sockets/body i operacje przed scheduler oraz ponownie zweryfikować dostęp każdego klienta. Dokumentacja granic: [Rust core](docs/RUST_CORE.md).

## Eksperymentalna integracja runtime — 4 grudnia 2026

Guard PostgreSQL nie jest serwerem uwierzytelniania: backend musi ustalić rzeczywistego owner i uprawnienia aktora. Guard odmawia na DB failure, drift, timeout, ręczny stop lub blokadę konta, ale odczyt nie blokuje późniejszej zmiany w innej transakcji. Pełny supervisor musi skoordynować durable commands z Dockerem i odłączyć wszystkich starych mutatorów.

Resource adapter wymaga kompletnego zweryfikowanego inventory i zgodności profili z rzeczywistymi limitami kontenerów. Token jest zachowywany po niepewnym błędzie/anulowaniu; nie wolno zwolnić go na podstawie timeoutu. Reconcile wymaga niezależnego upewnienia się, że operacja demona się zakończyła, nie tylko że zakończył się future klienta. Wyczerpanie metryk/budżetu nie uruchamia kontenera. Moduły nie są wystawione tenantom ani włączone w executable.

## Miejsca i konta — 4 grudnia 2026

Projekt otrzymuje rekord creating w transakcji pod wspólną blokadą pojemności przed operacjami uprzywilejowanymi. Provisioning jest poza transakcją; nieudany cleanup zachowuje rekord i miejsce do zweryfikowanego usunięcia zasobów. Sprawdzenie owner/quota nie korzysta ze starej kopii sesji. Zarówno school-email, jak i Entra serializują count+insert kont przez wspólny PostgreSQL lock. Przyszłe API restore/zmiany typu i zatwierdzenia wniosku muszą uczestniczyć w tym samym protokole; zwykła kontrola w frontendzie nie stanowi limitu.

## Conditional/Range static — 4 grudnia 2026

Preconditions i zakres są oceniane dopiero po bezpiecznym otwarciu pliku, sprawdzeniu mountu i limitów;304 nie obchodzi kontroli projektu/Host i bieżącej blokady właściciela (join users) w backendzie. Header allowlista nie zawiera cookies, Authorization ani Set-Cookie. Metadane służą słabemu ETag, nie gwarantują niemodyfikowalnego obrazu pliku przy zapisie w ten sam inode. Strumień nadal ma limit otwartego rozmiaru/zakresu i utrzymuje slot. Cache routingu i CDN pozostają niewłączone do odbioru unieważnień.

## Skan zależności i bundling — 4 grudnia 2026

Monaco bundlował własny DOMPurify3.4.17; samo nadpisanie pakietu npm nie poprawiało publikowanej kopii. Pełny lazy ESM jest teraz bundlowany z przypiętym3.4.18, blokadą importu starego źródła i weryfikacją dist. Potwierdzono poprawność w prawdziwym Chromium z lokalnymi workers. Szczegóły i źródła: docs/test-results/dependency-audit-2026-12-04.md.

RUSTSEC-2026-0459 nadal dotyczy opcjonalnego libsqlite3-sys w lock, lecz pakiet nie jest w aktywnym grafie PostgreSQL. CI blokuje aktywowanie SQLite i wykonuje scan aktywnego grafu; JSON nadal pokazuje wszystkie locked findings. Nie wolno traktować tej klasyfikacji jako poprawki SQLite ani dowodu bezpieczeństwa obrazów PHP. Skaner domyślnie odrzuca dowolny locked finding; aktywny tryb wymaga jawnego grafu. Wynik niekompletny/błąd API nie daje sukcesu.

## Granica waiterów scheduler

Globalny permit przed await ogranicza także oczekiwanie na mutex admission. Slot projektu jest przyznawany po sprawdzeniu owner. Timeout/abort klienta nie zwalnia worker capacity ani tokenu zasobów. Słabe referencje pul są usuwane, ale dopóki starszy wynik ma callera, nowy start tego samego projektu nie resetuje jego limitu. Te gwarancje nie ograniczają automatycznie połączeń przyjętych wcześniej przez przyszły gateway.

## Aktualizacja serde_json — 9 grudnia 2026

Audyt OSV aktywnego grafu wykrył `serde_json 1.0.154`: [RUSTSEC-2026-0649](https://rustsec.org/advisories/RUSTSEC-2026-0649.html) (walidacja RawValue), [RUSTSEC-2026-0650](https://rustsec.org/advisories/RUSTSEC-2026-0650.html) (przepełnienie stosu przy niezaufanym JSON) oraz [RUSTSEC-2026-0659](https://rustsec.org/advisories/RUSTSEC-2026-0659.html) (niepoprawny UTF-8/undefined behavior przy kluczach bool). Zaktualizowano wyłącznie wersję i checksum w `rust/Cargo.lock` do `1.0.157`, wskazanej jako poprawiona dla wszystkich trzech zgłoszeń. Nie wyciszono advisories ani nie zmieniono zakresu skanera.

Powtórne `cargo tree --workspace --locked --prefix none --format '{p}'` oraz `scripts/audit-rust-lock.py --active-only --resolved-tree …` sprawdziły208pakietów:0podatnych aktywnych wersji,1podatna wersja wyłącznie w lock (`libsqlite3-sys 0.37.0`, wcześniej opisany RUSTSEC-2026-0459). `cargo tree -i libsqlite3-sys --locked` nie wykazuje aktywnej zależności; SQLx nadal ma wyłączone default features i korzysta z PostgreSQL, bez SQLite. To nie jest poprawka opcjonalnego SQLite. Pełne testy Rust po zmianie zależności pozostają zadaniem CI; lokalnie nie wykonywano pełnego rebuild.

## Account pool activation — 2026-12-09

The root broker now uses a process-lifetime singleton lease shared with offline
migration, and refuses admission/startup while a migration journal is pending.
Backend refuses a mismatched root storage mode/quota. Per-project owner identity
comes from SQL, while account-level usage is hidden from collaborators. Shared
retired snapshots contain the complete owner's filesystem, remain root-private
and cannot be exposed through legacy project restore. Production migration and
verified account backup are recorded in the2026-12-09deployment report. A mounted
filesystem roundtrip does not establish full-stack disaster-recovery readiness.

## Rust static/shared account gate

Rust static ext4/device validation alone cannot attest that an operator bind
mount points to the correct account project leaf. Backend refuses
`STATIC_DELIVERY_BACKEND=rust` with `STORAGE_MODE=account` until root ready-binding
identity validation and wrong-bind regression tests exist. Existing production
uses the Python broker, which resolves ready owner/project bindings and compares
source/target dev+inode. This gate preserves the current integration without
claiming Rust shared-storage compatibility.

Experimental Rust account reader now performs ready-binding/source inode checks.
The backend safety gate is intentionally retained until real mount acceptance,
dynamic invalidation and independent pool audit are resolved. Neither production
reader nor runtime writer was switched by this experiment.

## Fingerprint scope for quota migration — 12 December 2026

Legacy tree_sha is a quiesced content/ownership fingerprint, not a complete
metadata attestation. It omits xattrs/ACL and hardlink relationships; changing
that hash in place could invalidate existing pending rollback journals. The
new copy-only shrink lab therefore explicitly checks file/directory xattrs,
symlink targets and hardlink equivalence, retaining the old fingerprint format.
A production migrator will need versioned complete inventory, strict quiescence
and durable publication/recovery; the lab is not that migrator.

## Quota journal boundary and backup capture race

The new journal is root-only and refuses symlink/hardlink/permissive/oversized
records, duplicate JSON fields and stale transitions. File/directory durability
and interrupted-temp refusal are tested; the source image is not modified by
this library. It has no clear API and does not attest supplied fingerprints.
Backup capture rechecks the existing migration marker under the writer lock,
closing a reproduced check-before-lock race. Complete backup-service lifecycle
serialization and all consumer quiescence remain future migrator requirements.

## Fenced publication boundary

Publication takes global backup before journal service/writer locks and checks
known-service quiescence only after locking. It refuses attached image mappings,
symlink/hardlink/permissive files, unknown bindings/generations and ambiguous
inventories. Streaming hashes and metadata reads are bounded by observed sizes;
new images never overwrite an unexpected retained/active destination. Re-fsync
on resume precedes published intent. No fence removal or consumer activation is
implemented; complete filesystem, DB/config coherence and actual operational
rollback remain required before production use.

## Unallocated owner quota plans

No-pool quota reconciliation uses a separate versioned plan, never a fabricated
manifest. SQL requires an empty project set and null project links for active
requests. Supplied absence evidence must match the source configuration hash,
owner, quota and transaction. This is a root caller prerequisite, not filesystem
proof produced by the database helper; re-attest while writers remain stopped.
Both variants share exact SQL CAS and cannot cross-use apply/rollback APIs or
audit markers. Neither clears migration fences or activates services.

## Quota configuration snapshots

Treat the recovery directory as production secrets. Use a dedicated root-owned
0700 directory outside projects and static roots. The offline caller holds
maintenance locks and pins the returned SHA-256 digest in its separate trusted
migration record. A digest stored beside a snapshot alone cannot establish
authenticity. Do not log the recovered plan or export the raw snapshot.

## Terminal revocation and runtime ownership

The backend bounds terminal setup to 15 seconds and the session to 30 minutes.
A denied session or project check closes the stream. If a periodic check is
still outstanding at the next five-second interval the session is closed too.
Audit failure prevents interactive access. The stream may close before the
underlying process exits. Never use a browser close event as evidence that
the manager can release a terminal lease or put the project to sleep.

## Odczyty HTTP zarządzane przez Rust — 14 grudnia 2026

Eksperymentalny klient nie przyjmuje docelowego adresu IP od użytkownika.
Identyfikator kontenera, projekt, właściciel, host i wersja stanu muszą
pozostać zgodne podczas wybudzania. Niepewnego żądania nie wolno ponawiać.
Przerwana odpowiedź wymaga sprawdzenia stanu pracy przed zwolnieniem
rezerwacji. Nie podłączaj tego klienta do publicznego ruchu przed odbiorem
izolacji sieci, obsługi nagłówków i sesji oraz odzyskiwania po awarii.

## Storage read policy (2026-12-15)

The Python broker requires an open regular file with exactly one link for
public delivery, editor reads, downloads and ZIP input. Directory index MIME
follows the actual index file. Existing multi-link files remain on disk but
must be replaced with independent copies before these operations work.
This descriptor check does not establish file provenance after a link has
been removed. Keep project identity, filesystem boundaries and kernel
hardlink restrictions in place. The same-filesystem benchmark uses temporary
files and does not demonstrate access across deployed project mounts.

### Ubuntu guard lifecycle

Ordinary service shutdown leaves tenant isolation in place. Rule updates
use a separate no-flush restore transaction per address family and only
rebuild the platform chain. Explicit removal belongs to a quiesced rollback.
See [Docker's filtering hook](https://docs.docker.com/engine/network/firewall-iptables/)
and [iptables-restore](https://man7.org/linux/man-pages/man8/iptables-restore.8.html).
