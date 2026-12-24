# Zawertun Engine — architektura i granice odbioru

## Szablon WordPress

Obraz PHP może zawierać jedną zweryfikowaną polską dystrybucję.
Instalator kopiuje pliki wyłącznie do pustego katalogu nowego projektu.
Jedno żądanie instalacji naraz może wejść do kolejki zapisu. Pozostałe
dostają HTTP 503 z Retry-After. Tworzenie bazy w panelu i przez szablon
korzysta z tej samej blokady właściciela w PostgreSQL. Rejestracja bazy
kończy się przed kopiowaniem plików. Broker uruchamia instalator po
niezmiennym ID kontenera. Dopiero znacznik sukcesu i kod wyjścia 0
pozwalają na końcowe sprawdzenie właściciela i publikację domeny.
[Obsługa awarii i ograniczenia](docs/WORDPRESS.md).

## Kolejka PHP i stan aktywności

Planista wlicza oczekiwanie na blokadę do czasu przydzielonego klientowi.
QueueFull oraz QueueTimeout oznaczają brak wykonania operacji przez to
zgłoszenie. WaitTimeout po przyjęciu nie rozstrzyga o stanie kontenera.
W tym przypadku nie zwalniamy rezerwacji na podstawie samego upływu czasu.
## Granice integracji — 14 grudnia 2026

Klient TypeScript może zarezerwować aktywność przez prywatne gniazdo Unix
i odebrać potwierdzenie od Axum. Po utracie odpowiedzi na rozpoczęcie
operacji sprawdza stan tego samego identyfikatora. Jedno konto może zajmować
do 32 wpisów, jeden projekt do 16, a cała platforma do 256. Ograniczenia
dotyczą rejestru aktywności, niezależnie od limitów kontenerów i kolejki.

Bieżąca trasa terminala sprawdza uprawnienia przed uruchomieniem powłoki
i przed udostępnieniem strumienia. Kończy dostęp po cofnięciu uprawnień.
Zamknięcie WebSocket nie dowodzi zakończenia procesu w kontenerze.
W trybie testowym Rust uruchamia powłokę przez Bollard i po zamknięciu
połączenia sprawdza stan procesu przez Docker. Tylko potwierdzony koniec
właściwego procesu zwalnia zajętą sesję. Opis protokołu znajduje się
w [dokumentacji Runtime Manager](docs/RUNTIME_EXECUTABLE.md#managed-terminal-transport).
Wdrożenie klienta wymaga obsługi utraty potwierdzeń, zadań w tle oraz
wyłącznego zarządzania Dockerem przez Runtime Manager. Do tego czasu
obecne trasy pozostają przy dotychczasowym mechanizmie wykonawczym.

## Trwała blokada po crash — 7 grudnia 2026

CrashFence jest małym modułem tego samego procesu. Fixed-name marker powstaje w prywatnym katalogu obok writer lock i jest utrwalany przed DB snapshot/Docker work. Kernel lock i marker mają odrębne zadania: pierwszy wyklucza współpracujących writerów, drugi zapobiega traktowaniu śmierci procesu jako dowodu quiescence. Restricted lab zachowuje marker aż do niezależnego teardown; read-only audit nadal jest dostępny.


## Approved PHP admission — 7 grudnia 2026

Runtime-store ma teraz odrębny approved snapshot; legacy read-only source nie jest automatycznie podnoszone do zaufanej polityki. Approved audit porównuje prywatną recipe z niezależnymi deployment pins i dokładnymi limitami runtime. ApprovedPhpStartGuard zachowuje generation/recipe z przyjętej floty, sprawdza świeże desired/eligibility i odmawia po drift. Zmiany intent version są dozwolone przy niezmienionej recipe; generation prywatnej konfiguracji nie jest intent epoch. Guard jest używany w restricted executable lab, ale nie rozwiązuje wyłączności legacy mutatorów ani produkcyjnego lifecycle.


## Trwała konfiguracja i transport — 7 grudnia 2026

Backend provisioning zapisuje `project_runtime_configuration` przed mutacją Docker i atomowo publikuje applied recipe wraz z `projects.container_id`. Generacja oraz poprzedni immutable ID wiążą przebudowę z aktualnym właścicielem/stanem. Pending/uncertain nie są zgodą na retry lub usuwanie po restarcie. To nadal legacy provisioning przez ograniczony broker; nie jest zakończonym przekazaniem jedynego writera do Rust. Rust snapshot PHP nie konsumuje jeszcze tej tabeli.

Rust transport wykonuje wyłącznie GET /version przed wyborem wspieranej wersji 1.44–1.53. Każde późniejsze URI jest jawnie prefiksowane, ponieważ sam ClientVersion Bollard 0.21.1 nie gwarantuje obecności prefiksu na przewodzie. Transport nie zastępuje autoryzacji, full-fleet verification ani host attestation.


## Activity lifetime — 6 grudnia 2026

Remote API zarządza bounded tokenami Reserved→Starting→Active, z bezpiecznym Rejected albo zatrzymanym Failed. Jedynie Reserve tworzy nowy token; Start nigdy nie odtwarza usuniętej tożsamości. Właścicielem aktywnych RAII leases jest DurableCommands/IdleSupervisor, dzięki czemu lifetime transportu nie jest utożsamiany z lifetime pracy użytkownika. Współdzielony ledger i guarded Docker owner pozostają jedyną ścieżką start/stop. Obecny proces nie odtwarza tego rejestru po crash bez niezależnej quiescence.

## Executable composition boundary — 6 grudnia 2026

PreparedRuntime/VerifiedFleet i DurableCommands są już używane przez istniejący executable w restricted disposable-CI flow, razem z rzeczywistym PostgreSQL i Bollard. Kontrola żądanego stanu ma osobny, niewystawiony publicznie Axum router z Unix peer credentials. Nie powstał nowy daemon dla każdego modułu. Publiczne wake i przekazanie writera dla całej instalacji nadal wymagają pełnego protokołu leases i aktualizowanego inventory; weryfikacja jednego początkowo zatrzymanego PHP jest tylko zakresem integracji.

## Źródło polityki PHP — 6 grudnia 2026

runtime-store::php zbiera tożsamość PHP i istniejące trwałe intents w read-only repeatable-read transakcji. Limity czasu i liczby rekordów są obowiązkowe. Właściciel, status, eligibility, wersja intent, slug, ID kontenera i przydziały podlegają ponownej walidacji. Niezależne przypięcia obrazu/sieci i domyślne polecenie zatwierdzonego obrazu pozostają osobnym źródłem wdrożenia. Nie powstaje nowy daemon, tabela kopii polityki ani drugi właściciel Docker.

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

The Node image entrypoint acquires docker-writer.lock in /run/zawertun-writer/private (runtime_writer named volume). The file/inode is persistent and never unlinked. Node retains descriptor9 across exec; Rust WriterLock must use exactly this same filesystem/inode during future handoff, not a copied lock file or separate directory. Only runtime mounts the private volume. Mutual exclusion is cooperative and does not drain Docker daemon work or control restart policies. The read-only Rust inspector remains read-only.


## Idle supervisor / durable commands — 2026-12-06

DurableCommands.idle_supervisor derives a sorted inventory from the same recovered registry and issues only one supervisor across coordinator clones. It exposes no raw manual-controller handle. Background idle/manual-drain admission checks command fences again under the intent gate after acquiring the project operation lock; a stop already accepted before the fence may finish. Manual stop applied by the owning durable command remains permitted through its own fence. Dropped/shut-down supervisor replacement requires complete manager recovery.


## Durable runtime commands — 2026-12-06

DurableCommands consumes a recovered controller, derives its owner registry internally, and exposes CAS desired-state changes plus guarded wake/lease admissions. Up to32 owned command tasks, at most one per project; rejected concurrent commands have no persistence side effects. Admission fencing invalidates pre-existing queued wake epochs before CAS. Successful PostgreSQL persistence precedes local application; active manual-stop leases return Draining for the existing supervisor. An uncertain commit/application stays fenced and requires independent DB/runtime quiescence and full recovery.


## Runtime startup integration — 2026-12-04

PreparedRuntime consumes a sealed VerifiedFleet once, derives the pinned Bollard targets, all PHP budget profiles, running companion reservations and recovery owner set together. The prepared object privately retains the writer lease and exposes only aggregate counts until recovery succeeds. PendingRecovery retains the separate session-quiescence activation gate. Scheduler failure classification distinguishes resource admission denial and pre-mutation busy from uncertain runtime failure.


## Capacity requests and runtime graph boundary (2026-12-04)

Fastify retains auth and provisioning. PostgreSQL project_requests/events store approval lifecycle,24h reservations, audit and notifications. Creation and approval share a capacity advisory lock; live projects plus approved unexpired reservations consume slots. Storage broker remains the final disk allocation authority. Failed provisioning restores an original unexpired reservation only after confirmed cleanup and fresh capacity validation.

Rust inventory separates untrusted Docker discovery from independent policy attestation and verified fleet profiles. Fleet graph includes PHP endpoints, SFTP/net2ftp roles and key volumes. The manager executable remains read-only until sole-writer handoff, trusted policy collection and activity reconstruction are integrated.


## Staged runtime recovery — 4 grudnia 2026

RecoveryPlan sprawdza pełną, stronicowaną listę intents PostgreSQL względem niezależnie zweryfikowanego inventory PHP, następnie odtwarza stan przez inspekcje Docker. Limity rozmiaru/cursorów i timeouty są obowiązkowe; błąd nie ujawnia częściowego controller i nie wykonuje start/stop/zapisówDB. Zablokowane konto otrzymuje lokalny ManualStopped bez nadpisywania trwałego intent. Wynik PendingRecovery nie udostępnia controller przed jawnym activate_after_quiescence: sesje przeżywające restart managera wymagają niezależnego wygaszenia/odtworzenia.11 nowych testów; lokalny Rust workspace169 passed,1ignored Docker opt-in. Rozszerzono też jawny test PostgreSQL o recovery; jego realny wynik wymaga osobnego joba CI. Pełny executable/collector/handoff nadal nie jest gotowy.

## Idle supervisor — 4 grudnia 2026

Opcjonalna biblioteka uruchamia pojedynczy bounded round-robin sweep; domyślnie32 wpisy co30s, próg idle600s, oczekiwanie stop do30s. Niedawne/manual-stopped/sleeping/unknown i projekty z HTTP/SFTP/terminal/background lease są pomijane bez Docker. Controller ponownie sprawdza aktywność przed mutacją. Missed ticks są pomijane; timeout/shutdown nie anuluje przyjętego stop ani nie zwalnia jego WriterLock/slotu/budżetu.10 regresji przechodzi; pełny workspace i CI opisuje raport docs/test-results/idle-supervisor-2026-12-04.md.

Supervisor nie jest uruchomiony w executable/production. Korzysta z niezmiennego zaufanego inventory PHP: dodanie projektu wymaga kontrolowanego odświeżenia tego snapshotu. Próg600s nie jest gwarancją stop dokładnie w600. sekundzie: opóźnienie obejmuje ceil(N/batch)×interval i bounded waits. Pełny gateway i rzeczywiste leases wszystkich operacji, security inventory, DB/runtime handoff i realne Docker tests nadal są wymagane.

## PHP / network adoption checks — 4 grudnia 2026

Dodano czyste walidatory konfiguracji PHP i sieci: przypięty image/network ID, użytkownik1000:1000, read-only rootfs, CapDrop ALL/no-new-privileges, prywatne namespaces, brak devices/host portów, bezpieczne bind/tmpfs i baseline masked/readonly paths, zaufany profil AppArmor lub etykiety SELinux, rotacja logów. Restart policy musi być `no`; stare `unless-stopped` wymaga jawnego handoff, bez automatycznej zmiany danych/usług. Topologia sieci jest dokładna i uwzględnia brak endpoint śpiącego projektu.

19 nowych regresji oraz144 testy całego Rust workspace, fmt i Clippy przeszły. To syntetyczne Docker inspect, nie test izolacji kernela. Walidatory nie są jeszcze podłączone do startup executable; pełne inventory, rzeczywiste fixtures Docker/LSM, efektywne cgroups/seccomp, izolacja host gateway i wyłączny writer nadal blokują aktywację. Szczegóły: docs/test-results/runtime-configuration-2026-12-04.md.

## Immutable Docker targets — 4 grudnia 2026

BollardOperations otrzymuje niezmienny bounded registry project/owner→pełny container ID z zaufanego inventory. Inspect/start/stop adresują wyłącznie ID. Inspekcja odmawia przy zmianie ID/name/labels/state, a nieznany projekt lub obcy właściciel nie powoduje zapytania do Dockera. Cztery testy przez lokalny fake-Docker Unix socket sprawdzają rzeczywiste ścieżki Bollard i odmowy. To test protokołu, nie prawdziwego demona ani izolacji kontenerów. Pełny security inventory i przekazanie wyłącznego prawa zapisu nadal blokują aktywację.

Stan: 4 grudnia 2026, gałąź `rust-core`. To opis implementacji i kierunku prac, nie potwierdzenie gotowości do wdrożenia.

## Cel jednego węzła

300 kont, 200 statycznych i 100 PHP, razem 300 projektów na i5-4440 / 4 CPU / 13 GiB / HDD 500 GB. Limit aktywnych PHP ma wynosić najwyżej 30; rzeczywista liczba może być niższa według ledger, cgroups i presji. 30 × 128 MiB = 3,75 GiB limitów pamięci; 30 × 0,25 CPU = 7,5 CPU sumy kwot. To nie jest gwarancja równoległej przepustowości na czterech rdzeniach. Ledger z CPU-overcommit 100% dopuści najwyżej 16 takich kwot przy czterech dostępnych CPU, jeszcze mniej przy niższym limicie wspólnego cgroup. Nie zwiększać overcommit bez pomiarów.

## Obecny przepływ

Cloudflare Tunnel → Caddy → istniejący Fastify / dostarczanie projektów. Entra, sesje, TOTP, frontend React/TypeScript i istniejące bazy pozostają w sprawdzonej implementacji. Statyczny projekt nie potrzebuje własnego runtime; opcjonalny prywatny Unix socket kieruje odczyt do Rust. Domyślna ścieżka pozostaje dotychczasowa.

Rust workspace ma już moduły `storage-read`, `static-service`, `resource-policy`, `scheduler`, `lifecycle`, `runtime-store`, `runtime-manager`. Nie tworzymy pustych crate ani stale działających procesów dla każdej proponowanej nazwy. Moduły mogą zostać scalone w jeden nieuprzywilejowany proces dopiero po integracji. Dostęp do Docker, mountów i systemowych zasobów pozostaje osobną granicą uprawnień.

## Runtime — nowa ścieżka biblioteczna

`RuntimeControl` → bounded fair `Scheduler` → `PostgresStartGuard` → `BudgetedOperations` → `BollardOperations`.

- Guard odczytuje PostgreSQL przed kolejką i po oczekiwaniu. Wymaga zgodnej tożsamości, Enabled i uprawnionego konta; błąd bazy, drift, timeout i brak bootstrapu odmawiają startu. Nie zastępuje uwierzytelnienia użytkownika w backendzie.
- Adapter zasobów otrzymuje niezmienny, zaufany profil i kompletny zweryfikowany inventory. Rezerwuje pod jednym ledger lock na świeżych metrykach hosta/cgroups/PSI, na ograniczonym blocking worker. Nie przyjmuje limitów z żądania ucznia.
- Token pozostaje po anulowaniu lub niepewnym błędzie. Dopiero zweryfikowana inspekcja po zakończeniu wcześniejszej operacji pozwala zmienić/release rezerwację. SFTP i inne companion resources muszą być ujęte w inventory; ich konserwatywne rezerwacje pozostają przez życie adaptera.
- Lifecycle rozdziela manual stop i sleep; leases HTTP/SFTP/terminal/background blokują zatrzymanie. Stop unieważnia stare wake, a przyjęte operacje utrzymują WriterLock do końca.

**Ta ścieżka nie jest jeszcze podłączona do executable ani produkcyjnego backendu.** Konstruktor inventory nie odkrywa ani nie weryfikuje limitów Docker samodzielnie. Guard PostgreSQL jest snapshotem, a nie transakcją obejmującą Docker. Nie wyłączono Node broker ani restart policies. Nie ma jeszcze pełnego handoff, okresowego supervisora, gateway utrzymującego wszystkie leases i rozstrzygania niepewnej operacji demona po awarii klienta. Sam flock nie gwarantuje wyłączności wobec starych mutatorów.

## Wybór PHP i storage

Na czas pomiarów zachowujemy Docker z izolacją i PHP-FPM ondemand. Porównanie z lekkim OCI wymaga oddzielnej VM i testów izolacji; brak wyników nie uzasadnia wymiany mechanizmu bezpieczeństwa. Nie budujemy własnego sandboxu PHP.

Loop/ext4 pozostaje aktywnym sposobem twardej kwoty. XFS/ext4 project quotas są kandydatami do porównania, a nie włączoną migracją. Nie zmieniamy filesystemu hosta. Przeniesienie wymaga pomiaru HDD/inode, testów symlink/hardlink/TOCTOU, kopii, pełnego restore i rollbacku.

## Konfiguracja i migracja

Nazwy istniejących parametrów zachowujemy: `MAX_PROJECTS` jest domyślną liczbą projektów nowego konta, `MAX_RUNNING` limitem aktywnych projektów, `PROJECT_STORAGE_MB`, `PROJECT_MEMORY_MB`, `PROJECT_CPU`, `PROJECT_PIDS` mają istniejącą semantykę MiB/kwoty CPU. Nowe limity typu/całości mają odrębne nazwy. Nie dublować ich sprzecznymi aliasami. Zmiana domyślnych wartości nie zmniejsza istniejących obrazów ani indywidualnych uprawnień. Kwota 100 MiB bazy jest wymaganiem odbioru; wspólna MariaDB nie zapewnia jej obecnie jako twardej kwoty per baza.

Nowa opcjonalna tabela intents jest addytywna. Wycofanie niewłączonego eksperymentu nie wymaga odtwarzania danych ani zmiany ruchu. Po rzeczywistym przełączeniu trzeba uzgodnić oba modele desired state i uwzględnić wszystkie późniejsze zapisy przed rollbackiem.

## Kolejność odbioru

1. Zakończyć testy integracji guard/ledger/controller i zapisu trwałego intent.
2. HTTP semantics i pomiary Static Service; potem ograniczony cache routingu z kontrolowanym unieważnianiem.
3. Wyłączny runtime writer, recovery inventory i PHP gateway; pełny test Docker/SELinux/AppArmor.
4. Atomowe miejsca globalne, wnioski, bezpieczne zmiany limitów i UI.
5. Porównanie storage/HDD, pełne backup/restore, testy mieszane 200+100, 60 min i soak w izolacji 4 CPU/13 GiB.

Raporty z tmpfs i innego procesora są pomiarami komponentów. Nie stanowią potwierdzenia pojemności całej platformy, HDD lub 99,9% skuteczności.

## Wykonane limity logiczne

Nowy projekt rezerwuje miejsce przez PostgreSQL advisory lock i transakcję tworzącą rekord creating. Domyślne 300/200/100 są niezależne od kwoty właściciela. Wszystkie statusy są liczone. Runtime broker respektuje MAX_TOTAL_PROJECTS, a bez tej zmiennej zachowuje zgodność z dawnym iloczynem MAX_USERS×MAX_PROJECTS. Aktualne defaults obejmują 300 kont, 30 aktywnych PHP, 512 MiB dysku konta i 160 GiB globalnego budżetu; jawnych istniejących wartości nie zmieniamy. Limit liczby projektów jest osobny: obecna instalacja ma maksymalnie pięć współdzielących jeden pool, a generic template zachowuje jeden. 300 nowych pul wymaga 150 GiB. Budżet logiczny nie zastępuje faktycznej wolnej przestrzeni, rezerwy hosta ani miejsca na backup. Wnioski i ich transakcyjne rezerwacje są zaimplementowane; pełny odbiór operacyjny pozostaje osobnym etapem. Istniejące pule 1200 MiB wymagają kontrolowanej migracji, nie zmiany samego env lub metadanych.

## Static Engine — wykonany protokół

Odczyt Rust ma conditional304 i single-byte Range206/416, przekazywane przez zaufany backend na prywatnym sockecie. Validators pochodzą z otwartego deskryptora; ETag jest słaby. Nie używamy jeszcze cache routingu ani TTL mogącego przedłużyć dostęp do zatrzymanego projektu. Każde żądanie jest nadal sprawdzane przez backend w PostgreSQL. Pooled keepalive istnieje jako opcjonalny eksperyment, lecz nie zmieniamy domyślnych wartości po wcześniejszych503 bez nowego pomiaru. Nowe static są bez kontenerów, a legacy static/docker zachowujemy do odrębnej migracji.

## Edytor i granica zależności

Monaco pozostaje częścią lazy frontend. Zamiast gotowych AMD assets jest budowany pełny ESM z lokalnymi workers i przypiętym DOMPurify3.5.1; alias oraz kontrola plików wynikowych uniemożliwiają przypadkowe opublikowanie starej wbudowanej kopii. Production-browser test sprawdza funkcje, nie tylko lockfile. Rust obecnie używa wyłącznie sterownika PostgreSQL; opcjonalny SQLite w lock nie jest aktywny i ma jawny CI guard do czasu przeglądu zgodnej poprawki.

## Waiterzy i połączenia

Scheduler przyjmuje najwyżej384 równoczesnych callerów,64 na projekt, z jawną konfiguracją i odmową nadmiaru. Limit jest niezależny od aktywnej pracy;50 wcześniejszych duplikatów nadal współdzieli jeden start. To nie jest pełny limit HTTP: przyszły gateway musi przyjąć własny permit przed odczytem/przetwarzaniem żądania, a leases muszą obejmować pełny czas streamu, SFTP/terminala/builda.

## Docker resource profiles — 4 grudnia 2026

Dodano czysty verifier resource profile: exact project/owner/name/labels, immutable 64-hex container ID, rzeczywiste dodatnie Memory/NanoCpus/PidsLimit poniżej zaufanych ceilings, swap równy RAM oraz jednoznaczny stan. MilliCPU jest zaokrąglane w górę bez overflow. Stare projekty nie otrzymują milcząco nowych defaults; inventory musi używać faktycznych limitów.

To nie jest pełny security inventory ani aktywny writer. Nadal wymagane są sprawdzenia mountów, sieci, capabilities/seccomp, efektywnych cgroups, restart policy, kompletności listy oraz wyłączny handoff. BollardOperations używa teraz przypiętego immutable ID; nie uznaje samego resource profile za pełny security inventory. Nie włączono nowego runtime i nie zmieniono serwera.

## Shared account disk (opt-in, 2026-12-09)

`STORAGE_MODE=account` replaces per-project physical allocations with one
root-private loop/ext4 image per owner. Separate project bind mounts retain UUID
paths and runtime namespaces; kernel filesystem capacity constrains combined
PHP/SFTP/API writes. Authoritative SQL owner binding is added by backend, never
accepted from tenant input. Quota reporting is account-scoped and hidden from
collaborators. Root nonsecret policy and backend mode must match before listen.
Legacy mode remains supported; a flag change alone cannot migrate data. Offline
single-image migration uses durable fence, singleton lease, content fingerprint
and prepublication rollback. See docs/SHARED_ACCOUNT_STORAGE.md for exact limits.

## Offline quota publication — 12 December 2026

QuotaJournal and Publication are root-only libraries outside the public API.
Publication owns backup→service→writer locks, refuses attached loops/unknown
service state and classifies exact image+manifest inventories. Publishing intent
precedes no-overwrite image renames; raw source manifest and source image remain.
Resume fsyncs observed names/files before published intent, covering rename/fsync
crash gaps. The batch journal keeps consumers fenced through PostgreSQL reconciliation,
configuration activation and reverse recovery. The [combined recovery test](docs/test-results/quota-config-recovery.md)
covers an offline ext4 pool and PostgreSQL restart. Independent verification
of all writers, restart of the entire host and safe final release of maintenance
mode remain open.

## Odtwarzanie stanu PHP

Po sprawdzeniu kontenerów menedżer porównuje pierwotny zestaw intencji
z jednym aktualnym odczytem PostgreSQL. Rejestr projektów pozostaje
nieaktywny do potwierdzenia zakończenia pracy poprzednich usług.
[Tryb diagnostyczny](docs/RUNTIME_EXECUTABLE.md#fenced-restart-diagnostics)
nie udostępnia operacji Dockera klientom.

## Odczyt HTTP w środowisku testowym

Moduł managedHttpReader ogranicza liczbę odczytów i utrzymuje rezerwację
na czas odbioru odpowiedzi. Kolejne sprawdzenia powiązania projektu
wykonuje przed wybudzeniem, po wybudzeniu i przed wysłaniem żądania.
W laboratorium Rust łączy się z kontenerem na porcie 8080 po sprawdzeniu
rezerwacji HTTP, właściciela, kontenera i sieci. Backend korzysta z gniazda
Unix. Adres IP kontenera pozostaje w menedżerze. Produkcyjny Caddy nadal kieruje ruch do dotychczasowych
usług. [Zakres integracji](docs/RUNTIME_EXECUTABLE.md#private-http-wake-and-drain).
