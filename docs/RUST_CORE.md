## 24 grudnia 2026 — Równoległe wybudzanie PHP

Bramka ma 12 s do przekazania żądania, w tym kolejkę, odbiór formularza,
wybudzenie i ponowną autoryzację. Po przekroczeniu czasu zwraca 503
z Retry-After 5. Spóźniona odpowiedź koordynatora nie uruchamia skryptu.
Bramka nadal czeka na rozliczenie operacji i nie zwiększa limitu kolejki.

Podczas ponownej inspekcji Docker odczyty stanu tego projektu czekają
na wynik. Błąd inspekcji nadal wymaga uzgodnienia stanu. Po potwierdzonym
wybudzeniu odmowa wydania dzierżawy przed rozpoczęciem pracy może zostać
potwierdzona przez klienta. Brak potwierdzenia operacji Docker ani aktywna
dzierżawa nie uprawniają do odzyskania miejsca przez upływ czasu.

Test w zadaniu rust-docker-adoption uruchamia scripts/test-runtime-docker.sh
na jednorazowym runnerze GitHub. Po próbie z Caddy koordynator sam usypia
PHP. Test sprawdza identyfikator kontenera, stan OOM i niezmieniony wpis
PostgreSQL po zatrzymaniu i po dwóch równoległych GET bez ponowienia.
Łącznie most ma potwierdzić 13 wymian. Próby awarii pozostają oddzielne.
Tylko w teście skracamy próg do 60 s. Dla próby pełnych 600 s ustaw
ZAWERTUN_TEST_IDLE_SECONDS=600 w pierwszym kroku testu Docker i zapewnij
co najmniej 30 minut na zadanie. Wynik pełnej próby wymaga osobnego pomiaru.
Nie zmieniamy progu produkcyjnego ani właściciela zapisu. Wycofanie zmian
nie wymaga migracji bazy danych.

## 24 grudnia 2026 — Szablon WordPress

[Instalator](WORDPRESS.md) korzysta z istniejącego właściciela operacji
Docker. Zmiana dotyczy ścieżki Node RuntimeBroker. Nie uruchamia drugiego
procesu zapisującego ani nie przełącza projektów na eksperymentalny runtime
Rust. Przed przejęciem zapisu przez Rust trzeba sprawdzić obsługę tej
operacji i zachowanie w razie utraty potwierdzenia.

## 19 grudnia 2026 — Odtworzenie usług w VM

[Próba 300 pul z PostgreSQL, MariaDB i PHP-FPM](test-results/reboot-services-2026-12-19.md)
sprawdza obecny broker i kolejność rozruchu Dockera. Właścicielem
kontenerów testowych jest skrypt gościa. Nie uruchamia on eksperymentalnego
menedżera Rust ani drugiego procesu zarządzającego kontenerami.

## 19 grudnia 2026 — Start Dockera po przywróceniu pul

[Próba 300 pul ext4](test-results/reboot-vm-2026-12-19.md) obejmuje działający broker Python i Docker na Ubuntu 26.04. Odbiór eksperymentalnego runtime Rust, PHP i fizycznego HDD pozostaje osobnym zadaniem.

## 16 grudnia 2026 — Granica odpowiedzialności przy migracji

Operacje drain i resume podczas zmiany limitu obsługują obecny broker
Node przez lokalne gniazdo. Narzędzie nie przełącza właściciela Dockera
na Rust. Nie uruchamiaj go równolegle z eksperymentalnym runtime.
Szczegóły znajdują się w SHARED_ACCOUNT_STORAGE.md.

## 16 grudnia 2026 — Kolejka uruchamiania PHP

Czas oczekiwania obejmuje wejście do planisty i odbiór wyniku. Odmowa
przed uruchomieniem zadania zwraca stan rejected. Backend może zamknąć
rezerwację aktywności. Po przekroczeniu czasu oczekiwania na zadanie,
które już przyjęto, pozostaje blokada do uzgodnienia stanu.
Próby z zatrzymanym zegarem Tokio obejmują 20 odmów przy limicie 16
aktywności, kolejny udany start oraz niepewny wynik po rozpoczęciu pracy.
Zmiany dotyczą eksperymentalnego menedżera.

Odrzucone wpisy nie mają aktywnego zadania. Gdy klient nie potwierdzi
odbioru odmowy, kolejna rezerwacja usuwa takie wpisy po 90 sekundach.
Aktywne operacje oraz nieznane wyniki nadal wymagają potwierdzenia.

### Próba 300 oczekujących w planistyce PHP

W katalogu rust uruchom
`cargo test --locked -p zawertun-scheduler --test school_burst`.
Dla 100 projektów po trzech klientów test zatrzymuje dwóch pracowników
i zapełnia 30 miejsc kolejki. Pierwsza fala przyjmuje 32 projekty
(96 oczekujących) oraz odrzuca 204 zgłoszenia. Tylko sterownik testu
ponawia odrzucone żądania. Kolejne fale przyjmują 32, 32 i 4 projekty.
Każdy projekt wykonuje dokładnie jedno zadanie. Po każdej fali liczba
oczekujących i długość kolejki wracają do zera.

Przed dodaniem testu do CI wykonano 50 powtórzeń w osobnych procesach
na i5-12450H pod Arch Linux, w zakresie systemd z CPUQuota=400%,
taskset 0-3, MemoryMax=13G i MemorySwapMax=0. Wszystkie przeszły bez OOM.
To kontrolowana próba logiki planisty z wirtualnym czasem Tokio.
Nie mierzy obsługi HTTP, wydajności dysku ani uruchamiania PHP w Dockerze.

## 16 grudnia 2026 — Rozliczanie rezerwacji

Po awarii porównujemy sumę limitów w rejestrze z oczekiwanym budżetem
kontenerów. Dane nie obejmują identyfikatorów użytkowników. Brak uzgodnienia
stanu lub przepełnienie licznika powoduje błąd zamiast wskazania wolnych zasobów.

W katalogu rust uruchom
`cargo test --locked --release -p zawertun-resource-policy --test reservations ledger_cycle_cost -- --ignored --nocapture`.
Dla 0/30/100/300 wpisów na i5-12450H mediany czasu cyklu wyniosły
146/194/304/627 ns przed zmianą i 217/212/321/623 ns po zmianie.
To pomiar samego rejestru z syntetycznymi metrykami, bez Dockera, dysku
i SQL. Nie potwierdza wydajności hostingu. Nie dodano osobnego cache.

## 15 grudnia 2026 — Połączenia czytnika statycznego

Opcjonalny keep-alive kończy odpowiedź nagłówkiem Connection: close
w ostatniej części czasu życia gniazda. Twardy limit nadal wynosi 15 s.
Backend wpuszcza 32 operacje dla Rust lub 2 dla Pythona, maksymalnie
300 razem z kolejką i 64 oczekujących na projekt. Po 1 s oczekiwania
zwraca 503. Dopiero po przyznaniu miejsca odczytuje bieżące uprawnienia.
Tryb kont ze wspólnym dyskiem nadal wymaga potwierdzenia powiązań
przed włączeniem Rust. [Wyniki](test-results/static-matrix-2026-12-15.md).

# Rust core — etap eksperymentalny

## Wynik shared storage core — 7 grudnia 2026

CI47780000821 dla acb89db:19jobs success. Test używa rzeczywistego SharedAccountStorage,1GiB+10MiB różnych UID w jednym poolu, kernel ENOSPC, drugiego account oraz rzeczywistego unmount/remount z nowego procesu. Nie jest to host reboot, PHP/SFTP end-to-end ani migracja serwera. Publiczny backend nadal korzysta z legacy storage; zmiana semantyki admission i lifecycle backup/archive jest następnym etapem.


## Wspólny pool konta — 7 grudnia 2026

Dodano rzeczywisty CI eksperyment jednego ext4 filesystemu na konto: dwa projekty różnych UID używają1GiB+10MiB bez równych przydziałów, pełny pool ma zwrócić ENOSPC, a inne konto nadal przyjmuje zapis. To etap wyboru/odbioru mechanizmu, nie aktywowany storage engine ani migracja produkcyjnych danych. Wynik realnego CI jeszcze nieznany. Integracja brokera, admission, mount recovery i backup/restore jest kolejnym etapem; szczegóły w docs/SHARED_ACCOUNT_STORAGE.md.


## Crash fence — 7 grudnia 2026

Restricted executable utrwala runtime-recovery.required po uzyskaniu writer lock. Marker nie znika na Drop/crash; explicit clear kontroluje oryginalny inode, permissions, single-link i owning PID, ale wymaga niezależnej quiescence. Istniejący marker blokuje mutującą aktywację, nie read-only audit. To etap fail-closed recovery, bez produkcyjnej aktywacji lub obietnicy odtworzenia utraconych leases.


## Targeted source przed wake — 7 grudnia 2026

ApprovedPhpStartGuard używa teraz approved_project(project,owner), a nie pełnego approved_snapshot(100). Jedno PK-filtered zapytanie ma tę samą projekcję i parse_approved co fleet audit, w RR/read-only transakcji z ograniczeniem czasu. Nie uruchamia globalnego orphan scan dla innego projektu. Niepewność samego target nadal blokuje; pełne startup/adoption zachowuje dotychczasowe globalne kontrole. To redukcja liczby odczytywanych rekordów, bez deklaracji zmierzonego RPS lub pojemności. Najnowszy wcześniejszy pełny CIc8866e1 przeszedł po19jobs w obu uruchomieniach.


## Approved source i guard — 7 grudnia 2026

Zrealizowano odczyt private runtime configuration, osobny --audit-approved-php oraz fresh approved start guard w restricted actual executable. Celowo zachowano oryginalny legacy read-only audit. Generacja i pełna recipe są fence, a świeży intent/eligibility pozostają źródłem pozwolenia na wake. Wcześniejsza blokada „Rust nie odczytuje nowej tabeli” jest rozwiązana dla tego zakresu. Produkcyjny lifecycle, dynamic fleet/image variants, consumers leases i crash recovery nadal wymagają pracy; realny CI najnowszej integracji jest w toku.


## Stan integracji — 7 grudnia 2026

Executable PHP + PostgreSQL + Unix activity przeszedł realny CI dla aa928ca i0710e1a. Collector obejmuje również natywną politykę SFTP; nowy scenariusz jednego PHP i jednego zatrzymanego SFTP oczekuje potwierdzenia po naprawie wersji API. Nie uruchamia ani nie zatrzymuje automatycznie companion SFTP. `b575b58` negocjuje wspierane Docker API 1.44–1.53 i przypina rzeczywiste URI; pięć focused testów transportu przeszło lokalnie.

Backend zapisuje już prywatną, trwałą politykę runtime oraz bezpiecznie zachowuje niepewne provisioning. Połączenie tej polityki z Rust snapshot, produkcyjny lifecycle i migracja konsumentów leases pozostają otwarte. Poniższe sekcje dokumentują wcześniejsze etapy, nie zastępują bieżącej listy blokad w STATUS.md.


## Własność aktywności między procesami — 6 grudnia 2026

Prywatny API uzyskał server-generated activity reservations i idempotent Start/Status/Complete. Rejestr jest utrzymywany przez DurableCommands i IdleSupervisor, nie przez transport HTTP. Aktywność nie wygasa automatycznie; utrata ACK nie zwalnia leases, a Complete wymaga potwierdzenia zakończenia całej operacji przez backend. Istniejący executable korzysta teraz z rzeczywistego Unix HTTP dla całego protokołu, równolegle z realnym SQLx/Bollard. Nie jest to jeszcze podłączenie production gateway/SFTP/terminal ani trwały rejestr sesji po crash. Szczegóły protokołu i recovery limits: RUNTIME_EXECUTABLE.md.

## Kompozycja executabla i prywatne sterowanie — 6 grudnia 2026

Istniejący binary otrzymał restricted disposable-CI --exercise-php-runtime, który konsumuje pełny VerifiedFleet i realny PostgreSQL source w PreparedRuntime/recovery, a następnie używa prawdziwego Bollard przez scheduler oraz atomic ledger. Nie ma fake metrics ani zamiennika bazy; CPU/RAM/cgroups/PSI czytane są na bieżąco. Jedyny PHP fixture musi być zatrzymany, restart=no i bez companions przed aktywacją. Aktywny HTTP lease chroni kontener podczas manual drain, a po zwolnieniu supervisor potwierdza stop; ręcznie zatrzymany projekt nie budzi się od wake. Nowy prywatny router enable/stop weryfikuje rzeczywisty Unix UID i CAS; jego actual Unix HTTP test przeszedł lokalnie. Zakres i remaining gates: RUNTIME_EXECUTABLE.md. To jeszcze nie deployable mixed-fleet writer.

## PHP w istniejącym executable — 6 grudnia 2026

Dodano opt-in `--audit-php DOCKER_SOCKET`. Istniejący binary łączy bounded SQLx PhpSnapshotStore z pełnym raw discovery, niezależnym zatwierdzonym image ID i prywatnymi przypięciami sieci/peerów, waliduje dwa snapshoty, następnie ponownie sprawdza PostgreSQL. Cmd/Entrypoint/Env pochodzą z zatwierdzonego obrazu, HOME z przepisu platformy, PS1 z aktualnego slug w PostgreSQL. Pełny zbiór discovered zh-p musi odpowiadać zbiorowi PHP; legacy static containers wymagają osobnego postępowania. Ręcznie zatrzymany lub zablokowany projekt nie może być running. To etap zbierania zaufanej konfiguracji dla Runtime Manager, bez Docker mutations i bez VerifiedFleet.

Zakres obecny: AppArmor, jeden zatwierdzony obraz, do100PHP, ceiling128MiB/0.25CPU/64PIDs, dokładna zgodność RAM z DB; net2ftp/SFTP nie są objęte wynikiem tego trybu. Wynik zawiera tylko liczniki i writer_ready=false/host_attestation=false. Lokalnie nowe7 testów audit passed, store5/5, PHP15/15, fleet5/5 i startup4/4. Rzeczywista próba całego CLI wraz z Docker i PostgreSQL nie została jeszcze wykonana; nie utożsamiać testów komponentów z odbiorem writera. Instrukcja: PHP_AUDIT.md. Pełny writer/handoff, wszystkie leases i test300sites pozostają kolejnymi etapami.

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


## Wspólny lock Node/Rust — 6 grudnia 2026

Rozpoczęto warunek konieczny integracji executable: rzeczywisty Node broker z nowego obrazu przechodzi przez launcher flock zgodny z Rust WriterLock. Prywatny named volume runtime_writer nie jest montowany do backendu. FD9 pozostaje przy procesie Node; drugi broker odpada przed unlink socketu. Launcher odrzuca links/hardlinks i niebezpieczne permissions; main Node sprawdza odziedziczony descriptor przed zmianą socketu. Nie usuwa lock file ani nie używa stale PID files.

Lokalnie219 Rust tests,21 Node broker tests,fmt/Clippy i odmowa testu Docker poza disposable CI przeszły. Pierwszy CI47664617636 potwierdził Docker image/lease/SIGKILL, lecz ujawnił fork/exec race w Rust Drop lock. Dodano jawny owner-PID-scoped unlock i deterministyczną regresję; poprawiony CI47665350065 dla8ca3564 zakończył się success we wszystkich16 jobs. To NIE jest pełny Runtime Manager executable/handoff: stare obrazy, Docker restart policies, kończące się mutacje, SFTP/terminal leases oraz trusted inventory collector nadal blokują przełączenie. Nie uruchomiono nic na production. Raport: docs/test-results/shared-writer-2026-12-06.md.


## Supervisor i bariery komend — 6 grudnia 2026

Potwierdzono i naprawiono race: idle/manual-drain supervisor ignorował command fence i mógł zatrzymać projekt podczas niepewnego CAS. Candidate i worker ponownie sprawdzają barierę; decyzja o przyjęciu stop jest atomowa z fence. Już przyjęte operacje kończą się normalnie. CommandFenced trafia do osobnego licznika deferred; inne błędy nie są ukrywane. DurableCommands wydaje jeden supervisor z tym samym, uporządkowanym inventory bez ujawniania raw controller. Powtórne attach, również przez clone, jest odrzucane; wymiana po zamknięciu wymaga pełnego recovery.

Lokalnie214 Rust tests passed +1jawnie ignored Docker lab, fmt/Clippy OK. Dodano6 regresji obejmujących bariery, późno przyjęty worker, normalny koniec wcześniej przyjętego stop, SFTP drain, niepewny enable i pojedynczy attach. CI47663352675 dla f9e3212 zakończyło się success we wszystkich16 jobs, w tym rzeczywisty PostgreSQL i Docker. Executable pozostaje read-only, serwer bez zmian. Raport: docs/test-results/idle-command-integration-2026-12-06.md.


## Trwałe komendy runtime — 6 grudnia 2026

Dodano DurableCommands: PostgreSQL CAS przed lokalnym enable/stop, jeden zaakceptowany rozkaz na projekt i globalnie32, bez nieograniczonej kolejki. Rozłączenie/timeout klienta nie anuluje przyjętej komendy ani nie zwalnia jej slotów. Niepewny commit, drift/deletion lub błąd zastosowania blokuje dalsze komendy/wake/leases projektu do niezależnego recovery. Potwierdzony stale CAS/account rejection pozwala na bezpieczną nową próbę. Lista właścicieli pochodzi z odzyskanego controller, nie z parametrów klienta.

Nowa regresja najpierw potwierdziła race: stary queued wake mógł uruchomić kontener podczas oczekiwania manual stop na DB. Fence instalowany przed CAS unieważnia stary epoch i blokuje świeże wake/leases, zachowując istniejące operacje/sesje. Fence pozostaje przy niepewności. Lokalnie208 Rust tests passed +1jawnie ignored Docker lab, fmt/Clippy OK. CI47662582789 dla2b7b7e0 zakończyło się success we wszystkich16 jobs, w tym rzeczywisty PostgreSQL i Docker; executable nadal read-only, serwer bez zmian. Raport: docs/test-results/durable-commands-2026-12-06.md.


## Composed runtime startup — 4 grudnia 2026

PreparedRuntime łączy jeden VerifiedFleet z pinned Bollard, ledgerem PHP + wszystkich running companions i dokładnym RecoveryPlan. Nie udostępnia operations/controller przed pełnym odzyskaniem stanu; PendingRecovery nadal wymaga jawnego potwierdzenia session quiescence. Writer lease pozostaje własnością przygotowanego/recovered managera. Nie uruchamia zatrzymanych SFTP/net2ftp; ich start wymaga nowego pełnego inventory i rezerwowania zasobów.

Test integracyjny wykrył utratę ResourceDenied na granicy scheduler/controller. Dodano ograniczone klasy wyniku, wspólne dla wszystkich coalesced waiters; zachowano poprzednie API scheduler i wszystkie limity. Test wcześniejszego ogólnego OperationFailed teraz wymaga dokładnego ResourceDenied. Lokalnie198 Rust tests passed +1jawnie ignored Docker lab, fmt/Clippy OK. CI47319556955 dla fa1cba8 zakończyło się success we wszystkich16 jobs, w tym composed startup z rzeczywistym Docker/PSI/cgroups v2; executable nadal read-only. Szczegóły: docs/test-results/runtime-startup-2026-12-04.md.


## Inventory graph integration — 2026-12-04

`discovery` collects a bounded, timed, repeated Docker snapshot including stopped managed containers. Its output is explicitly unverified. `fleet_profile` checks the complete referenced graph against independently trusted project owners, immutable image/container/network IDs and deployment policy. `companion_profile` validates SFTP and all three net2ftp roles, resource ceilings, mounts, environment, commands, namespaces and security settings. A claimed container volume path cannot replace an independent volume inspection. Unknown resources, partial companion sets, conflicting ownership or topology fail closed.

This is library integration, not the sole-writer executable. Legacy restart policies, image trust, host firewall enforcement and surviving session quiescence still require an explicit handoff. Unreferenced orphan networks/volumes are outside discovery coverage. Real net2ftp kernel fixtures remain gated. See docs/test-results/requests-fleet-2026-12-04.md.


## Staged runtime recovery — 4 grudnia 2026

RecoveryPlan sprawdza pełną, stronicowaną listę intents PostgreSQL względem niezależnie zweryfikowanego inventory PHP, następnie odtwarza stan przez inspekcje Docker. Limity rozmiaru/cursorów i timeouty są obowiązkowe; błąd nie ujawnia częściowego controller i nie wykonuje start/stop/zapisówDB. Zablokowane konto otrzymuje lokalny ManualStopped bez nadpisywania trwałego intent. Wynik PendingRecovery nie udostępnia controller przed jawnym activate_after_quiescence: sesje przeżywające restart managera wymagają niezależnego wygaszenia/odtworzenia.11 nowych testów; lokalny Rust workspace169 passed,1ignored Docker opt-in. Rozszerzono też jawny test PostgreSQL o recovery; jego realny wynik wymaga osobnego joba CI. Pełny executable/collector/handoff nadal nie jest gotowy.

## Domknięcie ręcznego stop — 4 grudnia 2026

Supervisor rozróżnia idle sleep i dokończenie istniejącego manual stop. Po opróżnieniu HTTP/SFTP/terminal/background leases dokańcza stop bez czekania600s i bez ponownego narzucania starego desired state. Nowe wake pozostają zabronione do jawnego enable; nowszy enable nie jest cofany przez zaległy drain. Zatrzymanie już przyjęte do wykonania zachowuje blokady po timeout; enable jest kolejkowany za operacją. Dodano3 regresje, dotychczasowe testy zachowano. Biblioteka nie jest jeszcze aktywowana na serwerze.

## Potwierdzony realny Docker test — 4 grudnia 2026

Commit48582c0: oba CI runs47308200984/47308215285 zakończyły się success, w tym rust-docker-adoption. Rzeczywisty PHP HTTP działał przed i po Bollard stop/start, a kernel potwierdził UID/GID1000, no-new-privileges, seccomp i cgroups v2 memory128MiB/swap0/CPU0,25/PIDs64. Docker potwierdził OomKillDisable=None; poprawka obsługuje ten format bez zezwolenia na true. Walidacja sieci śpiącego kontenera przeszła bez rozluźniania NetworkID. To test jednego środowiska, nie pojemności300 ani całej izolacji.

Zebrano też read-only baseline fizycznego serwera: Ubuntu26.04.1, i5-4440/4CPU,13336MiB RAM, HDD465,8GiB, Docker29.10.1/cgroups v2. Nie zmieniano usług, danych, sieci ani konfiguracji. Instalacja /opt/zawertun-host nie ma metadanych Git; przed wdrożeniem wymagane są identyfikacja snapshotu, backup i sprawdzony rollback.

## Disposable Docker CI — 4 grudnia 2026

Dodano job rust-docker-adoption na jednorazowym GitHub-hosted Ubuntu24.04. Buduje istniejący PHP image i sprawdza realny HTTP, UID/GID, AppArmor/no-new-privileges/seccomp oraz efektywne cgroups v2 RAM/swap/CPU/PIDs przed i po teście Rust stop/start. Test wymaga jawnego opt-in, przypiętych lab IDs i etykiet; poza tym środowiskiem skrypt odmawia pracy. Zwykłe cargo test pokazuje ten przypadek jako ignored; osobny CI job uruchamia go jawnie z --ignored.

Lokalnie sprawdzono kompilację, Clippy, format, składnię bash i odmowę poza CI. Wynik rzeczywistego demona musi być odczytany z osobnego joba; nie utożsamiać go z syntetycznymi154 testami ani testem300 witryn/HDD. Nie zmieniano production.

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

Weryfikacja: 6 testów resource profile, pełne `cargo test --locked --workspace`, `cargo fmt --all --check` i workspace Clippy z `-D warnings` przeszły. Testy są syntetycznymi odpowiedziami Docker inspect, nie pomiarem rzeczywistych kontenerów. CI poprawki frontend `78b609e`: run47244783549 zakończony success, w tym browser-interface oraz oba audyty npm.

## Korekta po CI — 4 grudnia 2026

CI `47242869771` ujawnił nową advisory GHSA-hrxw-jjj6-2g2j obejmującą także DOMPurify 3.4.18. Poprzedni wynik audytu był pomiarem w czasie, nie gwarancją braku późniejszych advisories. Sanitizer zaktualizowano do 3.5.1, a Vite do 7.3.8; verifier nadal odrzuca stare prebuilt Monaco i sprawdza emitted ESM. Naprawiono synchronizację testu przełączania modeli edytora. Pełny npm audit: 0 findings; production build i verifier przeszły. Nie wyłączono testów ani progów audytu.

## Bounded waiters — 4 grudnia 2026

Scheduler ma osobne limity384 globalnych callerów i64 na projekt, konfigurowalne przez trusted new_bounded. Pierwszy i duplikujący caller liczą się do limitu; globalny permit jest pobierany przed pierwszym await. Drop/timeout callerów nie anuluje przyjętego startu. Słabe pule utrzymują ten sam limit także po zakończeniu operacji, jeśli wcześniejszy caller jeszcze nie odebrał wyniku. Sześć regresji i50 wcześniejszych duplikatów przeszły; cały workspace/Clippy również. Sockety i wstępna obsługa HTTP przed scheduler wciąż wymagają osobnego gateway admission.

## Kontrola zależności — 4 grudnia 2026

Skan208 locked crate wykrył opcjonalny libsqlite3-sys z RUSTSEC-2026-0459. Nie ma go w aktywnym grafie obecnych features, w tym dla wszystkich targetów/dev/build. CI blokuje jego włączenie i sprawdza OSV aktywnego grafu; JSON nadal pokazuje locked finding. Nie wymieniamy publicznego API SQLx na wewnętrzne crate ani nie twierdzimy, że nieużywany SQLite został naprawiony. Skan nie obejmuje obrazów PHP i bibliotek systemowych. Szczegóły: [raport](test-results/dependency-audit-2026-12-04.md).

## Static HTTP — 4 grudnia 2026

Dodano weak validators i Last-Modified, conditional GET/HEAD i304, pojedyncze Range206/416 oraz konserwatywny If-Range. Backend przekazuje wyłącznie ograniczone nagłówki reprezentacji i statusy, a Host/status projektu są sprawdzane przed każdym odczytem, także304. Cookies/Authorization nie są przekazywane,503 zachowuje Retry-After1. Nowe static są bez kontenera; istniejące static/docker nie są zmieniane. [Raport](test-results/static-http-2026-12-04.md) i [polityka crate](../rust/crates/static-service/README.md) opisują słabe validators, same-inode-write i ograniczenia zakresów. Cache, SPA, kompresja i domyślny keepalive pozostają do odbioru; nie stosujemy TTL zastępującego prawidłowe unieważnienie zatrzymanej strony.

## Integracja bibliotek — 4 grudnia 2026

`RuntimeControl` wymaga `StartGuard` i WriterLock. `PostgresStartGuard` korzysta z `IntentStore`: sprawdza właściciela, Enabled i stan konta przed kolejką, po oczekiwaniu i przed wywołaniem start. Liczba zapytań i ich czas są ograniczone; nie ma fallbacku allow. Także nowe leases i enable wymagają guard. Zmiana manual stop podczas oczekiwania na odpowiedź bazy nie może zostać nadpisana starym enable. To snapshoty PostgreSQL, nie atomowa transakcja DB↔Docker ani zapis desired state przez controller.

`BudgetedOperations` opakowuje `ContainerOperations` (w tym Bollard), otrzymuje ledger i kompletny, niezależnie zweryfikowany inventory/profil. Profile muszą odpowiadać rzeczywistym limitom Docker; konstruktor nie dokonuje tej inspekcji sam. Rezerwacja pobiera świeże metryki RAM/CPU/PSI/cgroups v2 wewnątrz ledger lock na ograniczonym blocking worker. Błąd/wyczerpanie zasobów przed mutacją pozostawia controller Stopped, więc wake można ponowić po zwolnieniu miejsca. Anulowanie podczas rezerwacji lub Docker nie gubi tokenu. Niepewny wynik wymaga `reconcile_project` po niezależnym potwierdzeniu końca operacji demona, a następnie reconcile controller. Potwierdzony stop zwalnia token. Companion resources muszą być ujęte w inventory i są zachowawczo rozliczane przez całe życie adaptera.

Testy fake-adaptera obejmują rezerwacje, brak metryk, konkurencyjny start, anulowanie blocking read, niepewny stop, obcego właściciela i retry po zwolnieniu miejsca. Oddzielny test PostgreSQL sprawdza rzeczywisty guard SQLx z CAS, manual stop, blokadą konta, obcym owner, drift i zamkniętym poolem. `tests/runtime-store-postgres.sh` uruchamia obie integracje PostgreSQL na prywatnym Unix socket bez TCP. CI ma osobne zadanie z jednorazową bazą bez sieci TCP, żeby workspace bez zmiennej socketu nie był mylony z wykonaniem tych integracji.

Executable wciąż wystawia tylko read-only inspector. Nie wdrożono pełnego recovery inventory, pojedynczego właściciela względem Node/Docker restart policy, trwałych poleceń start/stop ani gateway HTTP/SFTP/terminal. Nowe elementy są połączonymi bibliotekami i testami, nie produkcyjnym runtime. Aktualny cel i granice opisuje [ARCHITECTURE.md](../ARCHITECTURE.md); starsze sekcje poniżej dokumentują poprzednie przebiegi.

## Stan po ostatnim przebiegu

`zawertun-runtime-store` dodaje osobną tabelę PostgreSQL z trwałym stanem `enabled` / `manual_stopped`, wersją `epoch + revision`, transakcyjną zmianą dotychczasowego `projects.status` i stronicowym odczytem do odtwarzania po restarcie. Odmawia zmian przy niezgodności z dawnym statusem, dla obcego właściciela, starej wersji i zablokowanego konta. Migracja w `rust/crates/runtime-store/migrations/` jest **opcjonalna**, nie jest włączona do startu produkcyjnego backendu. Bootstrap wymaga wyłączenia starszych procesów zapisujących; sama tabela nie uruchamia Dockera. Test na oddzielnym PostgreSQL 17.12 przez prywatny Unix socket objął 300 syntetycznych rekordów, paginację, współbieżny CAS, blokadę konta i wykrycie rozjazdu. Nie były to prawdziwe konta uczniów ani test 300 kontenerów.

`zawertun-runtime-inspector` ma współdzieloną blokadę jądra dla przyszłego właściciela zapisu, przetestowaną również po zabiciu procesu. Jest to mechanizm kooperacyjny: obecny broker Node, polityka restartu Dockera oraz administrator Dockera mogą go ominąć. **Jedyny właściciel operacji Docker, automatyczny start/stop PHP i rekoncyliacja Dockera nie są jeszcze wdrożone.** Nie wolno uruchamiać dwóch mutatorów w przekonaniu, że sama blokada je odizoluje. Executor `Scheduler` używa kolejki fair per właściciel, ogranicza backlog oraz odmawia współdzielenia wyniku między właścicielami. Zaufany caller musi przekazać prawidłowy owner UUID, a ACL/state/cgroup reservation przed Docker-em wciąż nie są podłączone. Maszyna stanów chroni również lease zadania w tle. Dla realnego idle stop każde wejście HTTP, SFTP, terminala i zadania musi faktycznie utrzymywać odpowiedni lease przez cały czas działania.

Static Service pozwala wyłącznie w eksperymencie ustawić 1–16 slotów odczytu, 0–256 oczekujących i timeout 50–5000 ms; domyślne wartości 4/32/1000 ms, limit połączeń i wyłączony keep-alive nie zmieniły się. Prywatne `/_metrics` podaje dwa liczniki odmowy (`queue_full`, `queue_wait_timeout`); backend nie przekazuje tej trasy użytkownikom. [Macierz z pomiarami](test-results/static-queue-matrix-2026-12-02.md) potwierdziła, że badane 503 były skutkiem pełnej kolejki, a liczba błędów zmienia się między przebiegami. Keep-alive pozostaje wyłączony domyślnie. To nie jest wynik z HDD ani pełnego stosu.

Gałąź `rust-core` zawiera samodzielny workspace `rust/`. Istniejące API Fastify, broker storage i ograniczony broker Docker pozostają źródłem prawdy; instalator i Compose ich nie zastępują. Migracja kont, projektów, haseł, obrazów i bazy nie jest wykonywana. Funkcjonalne Entra OIDC, TOTP, PostgreSQL, MariaDB, Caddy i frontend pozostają w obecnej implementacji.

## Zawartość

Timer kolejki scheduler sprawdza unikalną tożsamość wpisu, nie tylko owner/project: termin zakończonego zadania nie może wygasić kolejnego wake tego samego projektu. Regresja z wirtualnym czasem Tokio odtworzyła błąd przed poprawką i przeszła po niej.
Konstruktor eksperymentalnego controller wymaga przejętego `WriterLock`; przyjęte zadania utrzymują guard także po anulowaniu klienta i usunięciu uchwytów. Testy start/stop sprawdzają, że drugi writer nie przejmie blokady przed zakończeniem zadania. Blokada nie obejmuje Node broker ani restart policies. Po błędzie transportu ponowne reconcile wymaga niezależnego potwierdzenia zakończenia operacji Docker: zakończenie future klienta nie dowodzi, że demon zakończył pracę. Pełny odbiór tego scenariusza z Dockerem pozostaje wymagany.
- `zawertun-storage-read`: otwiera regularne pliki względnie do deskryptora projektu przez Linux `openat2`, bez symlinków, hardlinków i przejść przez montowania, z limitem 20 MiB. Wywołujący musi wybrać zaufany katalog projektu, sprawdzić dostęp i ograniczyć strumień do zweryfikowanego rozmiaru. Brak `openat2` powoduje odmowę. Katalog projektu nie może być kontrolowany przez użytkownika na poziomie katalogu nadrzędnego.
- `zawertun-static-service`: eksperymentalny serwer Axum tylko dla GET/HEAD `/public/<uuid>/<ścieżka>` na osobnym sokecie Unix. Strumieniuje dane, ogranicza cztery jednoczesne odpowiedzi i odrzuca nadmiar. Nie implementuje API zapisu, archiwów, mountu ani uwierzytelniania; dlatego nie jest zamiennikiem obecnego brokera i nie wolno podłączać go do produkcyjnego backendu.
- `zawertun-scheduler`: executor startów ogranicza kolejkę do `parallel + queued`, kolejkuje round-robin per authenticated owner, ogranicza backlog per owner, wygasza oczekiwanie i łączy identyczny projekt tylko dla tego samego owner UUID. Timeout/rozłączenie klienta nie anuluje przyjętej operacji. Po zamknięciu ostatniego uchwytu workerzy przestają przyjmować pracę i odrzucają zadania z kolejki po zakończeniu bieżącej operacji. Nie zarządza Dockerem i nie dokonuje rezerwacji zasobów. Rzeczywista operacja musi ponownie sprawdzić uprawnienia, stan projektu i zasoby po oczekiwaniu; gateway musi osobno ograniczyć liczbę oczekujących połączeń.
- `zawertun-resource-policy`: pobiera dane pamięci, load average i Linux PSI dla CPU, pamięci i I/O oraz sprawdza jawne progi. Brak lub błąd metryki powoduje odmowę. Pomiar hosta jest tylko chwilowym odczytem; bez ledger i osobnej kontroli cgroups nie rezerwuje zasobów ani nie może samodzielnie podejmować decyzji o uruchomieniu kontenera. Odczyt jest blokujący i w Tokio wymaga wydzielonego zadania blokującego.
- `zawertun-project-lifecycle`: [maszyna stanów](../rust/crates/lifecycle/README.md) rozdziela ręczne wyłączenie od uśpienia, koordynuje przejścia i chroni aktywne sesje HTTP/terminal/SFTP. Jest w pamięci, bez bazy i Docker; nie uruchamia ani nie zatrzymuje projektów.
- `zawertun-runtime-inspector`: read-only proces Bollard na prywatnym Unix socket, weryfikuje tożsamość kontenera i zwraca jedynie wybrane informacje o stanie. Nie zastępuje obecnego brokera i nie jest jeszcze połączony z API.

W `zawertun-runtime-inspector::control` operacje Bollard są połączone z lifecycle i bounded fair scheduler. Przed startem wymagane są jawna rejestracja projektu, owner UUID i desired state z zaufanego źródła oraz inspekcja Docker (`reconcile`). Rejestr jest ograniczony do 10 000 projektów; ponowna rejestracja nie resetuje stanu. Po restarcie projekty zaczynają od Unknown. `stop` natychmiast blokuje nowe leases, zwiększa generację i unieważnia wcześniejsze oczekujące wake nawet po ponownym `enable`. Stop podczas startu wykonuje następnie kompensujący stop. Przyjęty stop działa w ograniczonym (8 slotów) zadaniu supervisora także po anulowaniu klienta. Błąd lub panika podczas mutacji pozostawiają Unknown do jawnej inspekcji. Leases HTTP/SFTP/terminal/background blokują stop; po ich zakończeniu nadzorca musi ponowić próbę. `idle_stop` wymaga 600 sekund bez aktywności, zachowuje Enabled i dopuszcza późniejsze wake. Nie podłączono okresowego supervisora ani rzeczywistych sesji.

Trzynaście testów koordynacji używa fałszywego adaptera; ścieżka sleep→wake korzysta z prywatnego helpera o krótkim okresie idle, podczas gdy publiczne API ma stałe 600 sekund. Moduł nie jest podłączony do executable, backendu, `runtime-store` ani resource ledger. PostgreSQL CAS i lokalna zmiana desired state nie stanowią jeszcze skoordynowanej operacji. Nie przeprowadzono odbioru z Dockerem. Kod pozostaje eksperymentalny do ukończenia koordynacji trwałego stanu, zasobów, recovery i wyłączenia starych zapisujących ścieżek. Wycofanie tego eksperymentu nie wymaga migracji danych: obecny backend i broker nadal obsługują cały ruch.

Ledger w `resource-policy` dodaje atomową rezerwację w jednym procesie, kontrolę efektywnych limitów hierarchii cgroups v2 i PSI oraz obowiązkową rekoncyliację po starcie. Wszystkie operacje runtime muszą przechodzić przez jednego nadzorcę, a zwolnienie rezerwacji wymaga faktycznego i zweryfikowanego zatrzymania kontenera. Ledger nie jest rezerwacją jądra i nie jest połączony z Dockerem. Opisane wyżej zastrzeżenia dotyczące samej migawki nadal obowiązują.

PHP-FPM w obecnym obrazie już korzysta z `ondemand`. Obecny broker runtime ma ograniczony interfejs do Docker Socket. Uruchamianie kontenerów na żądanie wymaga dodatkowego gateway, rozróżnienia ręcznie zatrzymanego projektu od projektu uśpionego, koordynacji żądań w trakcie zatrzymania oraz zasad dla terminala, SFTP i zadań w tle. Zmiana sposobu routingu ani restart policy bez tych elementów może naruszyć istniejące funkcje i izolację.

## Testy i pomiary

Wymagany Linux z obsługą `openat2` i testowany Rust 1.99.1. Na maszynie programisty, bez dostępu do stosu produkcyjnego:

```sh
cargo test --locked --workspace --manifest-path rust/Cargo.toml
cargo clippy --locked --workspace --all-targets --manifest-path rust/Cargo.toml -- -D warnings
python3 -m unittest discover -s tests -p test_storage.py
POSTGRES_BIN_DIR=/ścieżka/do/bin tests/runtime-store-postgres.sh
```

[Porównanie odczytu](test-results/static-rust-comparison-2026-12-02.md) obejmuje tymczasowe dane i zawiera dokładne polecenia. Nie jest testem PHP, całego API, 300 kont, HDD ani targetu i5-4440. Wyniki pełnego stosu muszą zostać zebrane w oddzielnym środowisku na porównywalnym sprzęcie; `tests/php-300-load.mjs` wymaga oznaczonej jednorazowej VM.

## Migracja i rollback

Ta rewizja niczego nie migruje i nie wymaga zmiany produkcyjnej bazy. Przed każdą przyszłą integracją trzeba przygotować zweryfikowaną kopię migracyjną, utrzymać zgodność tabel i sesji Entra, przeprowadzić testy różnicowe protokołu, izolacji, zmian danych, rebootu i pełnego odtworzenia. Nowy komponent musi być domyślnie wyłączony i mieć możliwość wycofania ruchu do poprzedniego brokera. Wszelkie dane zapisane po przełączeniu należy uwzględnić przed odtwarzaniem starszej kopii. Szczegóły obecnych kopii i przywracania są w [MIGRATION.md](MIGRATION.md) i [BACKUPS.md](BACKUPS.md).

## Eksperymentalne połączenie odczytu statycznego

Backend przełącza transport zmienną `STATIC_DELIVERY_BACKEND=python|rust`; brak zmiennej oznacza dotychczasowy broker Python. `rust` korzysta wyłącznie ze stałej ścieżki `/run/zawertun-static/static.sock`. Autoryzacja projektu, sprawdzenie stanu `running`, runtime `static` i dokładnego hosta pozostają w backendzie, zanim zapytanie trafi do wybranego gniazda. Socket musi być dostępny wyłącznie zaufanemu backendowi: serwer tworzy go z trybem 0600 w prywatnym katalogu. Ścieżki i wybór socketa nie pochodzą z żądania użytkownika. Przy braku serwisu backend odmawia obsługi statycznej, a healthcheck zgłasza awarię zamiast niejawnie przełączać transport.

Rust w trybie normalnym sprawdza, czy katalog projektu jest odrębnym zamontowanym systemem ext4. Tymczasowe fixture wymagają jawnych zmiennych `ZAWERTUN_EXPERIMENTAL_STATIC=1` oraz `ZAWERTUN_STATIC_ALLOW_UNMOUNTED=1`; drugiej zmiennej nie wolno ustawiać dla prawdziwych danych. Odczyt odrzuca hardlinki, które starszy broker mógł zaakceptować. To celowa zmiana polityki bezpieczeństwa i wymaga kontroli zgodności przed migracją.

`infra/experimental/zawertun-static.service` i `infra/experimental/compose.rust-static.yaml` są wyłącznie materiałem do izolowanego odbioru. Nie są instalowane ani uruchamiane przez produkcyjne skrypty. Przykładowy proces musi zostać sprawdzony z rzeczywistymi mountami tworzonymi po jego starcie, z resetem po awarii i z SELinux Enforcing na RHEL; jednostka wymaga instalacji `rust/target/release/zawertun-static-service` pod `/opt/zawertun-host/bin/` i widoczności katalogu socketu w backendzie. Sam wynik testu na zwykłych katalogach nie potwierdza tych warunków.

Na odizolowanym stosie do wycofania połączenia przywróć `STATIC_DELIVERY_BACKEND=python` w chronionym `.env` i uruchom backend ponownie bez eksperymentalnego pliku Compose. Przy zastosowaniu override użyj jawnie wyłącznie pliku bazowego, np. `docker compose -f docker-compose.yml up -d --force-recreate backend`. Następnie zweryfikuj `/api/health`, status projektu i dostępność jego statycznych plików. Nie odtwarzaj starych danych z kopii bez uwzględnienia późniejszych zapisów. Brak podłączenia przez feature flag pozwala zatrzymać eksperymentalną usługę bez migracji bazy lub plików.

Do testu w prywatnym katalogu, bez Dockera i bez danych produkcyjnych:

```sh
cargo build --locked --manifest-path rust/Cargo.toml -p zawertun-static-service
cd apps/backend
ZAWERTUN_RUST_STATIC_TEST_BIN="$(pwd)/../../rust/target/debug/zawertun-static-service" node --import tsx --test test/staticRust.integration.ts
```

Serwer ogranicza cztery aktywne strumienie i 32 oczekujące operacje z limitem jednej sekundy, 384 przyjęte połączenia, nagłówki do 16 KiB oraz całkowity czas połączenia do 15 sekund. Testy na prywatnych socketach obejmują powolne nagłówki, nieczytane pliki oraz anulowanie zawieszonego handlera. Testy długotrwałego DoS i współpracy z rzeczywistym proxy nadal są wymagane. Nie podłączono runtime inspector ani ledger do zarządzania kontenerami; wszystkie zmiany uruchamiania i usypiania PHP pozostają w toku.

Pierwszy realny CI run47248660709: PHPHTTP/kernel UID/AppArmor/seccomp/cgroups passed, Rust odrzucił Isolation. Przyczyną jest wymaganie jawnego OomKillDisable=false zamiast obsługi null/unset na cgroups v2; opcja nie jest tam wspierana. Walidator odrzuca true, akceptuje unset/default; limity memory/swap i test kernela pozostają obowiązkowe. Dodano regresję i ograniczoną diagnostykę tego pola. Źródło: https://docs.docker.com/engine/containers/runmetrics/ . Dalszy realny test pozostaje wymagany; nie wyłączono joba.

## 2026-12-09 shared-storage integration gate

Shared account storage is being integrated into the existing production path,
not replacing authentication or enabling the experimental Rust Docker writer.
CI2475ccb passed; new migration/restore real-mount proofs await their run.
A newly published active serde_json advisory was fixed through1.0.157 with no
security-check suppression. Whole-host300site capacity remains unproven.

Shared storage production update:6422a7c deployed after19/19CI jobs; existing
static project migrated with content fingerprint preservation. New backend/UI
use common account usage. Rust runtime writer remains disabled. See deployment
2026-12-09 report; this is not a full-stack capacity or reboot acceptance test.

## Background supervisor executable acceptance (2026-12-09)

The disposable real PG/Bollard/Unix-peer exercise now owns `IdleSupervisor` as a
background task, not manual sweep calls. A bounded watch channel retains just
the latest sweep counters; observer slowness/disconnection cannot block scans.
The fixture waits for two completed scans with active HTTP activity, completes
the lease over the private API, then requires automatic manual drain, confirmed
Docker stop and unchanged durable ManualStopped intent. It sends shutdown and
awaits the owned task. Only the lab interval becomes1s; idle remains600s.
This prepares long-lived composition acceptance; it is not the production daemon
or HTTP wake gateway, nor a600second idle test. Real Docker CI is required.

CI48260674986/de1c288 completed19/19success, including the actual background
supervisor exercise. Local16supervisor tests, cargo fmt and Clippy passed.
This remains disposable acceptance; no production Rust writer was enabled.

Shared bind security gate: the Rust reader's ext4/device check accepts a bind
mount but does not attest owner/project/generation and dev+inode against root
ready metadata. The Python broker does. Explicit rust+account configuration is
therefore refused until attestation/invalidation and wrong-bind mount tests exist.
Path confinement alone cannot prove the correct leaf was mounted by the operator.

## Experimental shared static attestation — 2026-12-12

`ZAWERTUN_STATIC_STORAGE_MODE=account` is an explicit root-only standalone reader
experiment. It validates protected ancestor FDs, bounded0600single-link typed
root manifests, canonical nonnil UUIDs/unique bindings and a startup owner/generation
index. Each file open receives fresh ready-state/source UID and dev+inode checks
before and after opening. Migration journals, source swaps, wrong sibling/pool
mounts and stale generations fail closed. Legacy mode remains default.

Local static package26tests, fmt/check and Clippy all-targets passed. A hosted
root lab exercises real ext4/binds, foreign-account/sibling/whole-pool negatives,
HEAD, deleting/generation drift, source/ancestor symlinks, migration fence and
reader restart. Its first real CI result must be recorded before acceptance.

Limitations: newly added projects require reader restart; startup index does not
provide dynamic route invalidation. This relies on the root broker to attest loop
BACK-FILE/capacity; it is not independent host attestation. Backend rust+account
gate remains present and production remains Python. No public compatibility or
performance claim follows from these local tests.

Real acceptance result: CI48983826083 for5b23b99 passed19/19jobs, including
`rust_shared_static_binding=true`, wrong sibling/whole pool refusal, fresh state
and generation fences. New project restart restriction and production_ready=false
were preserved. Root lab remains separate from real-user production traffic.

## Trusted index reload — 2026-12-12

The standalone experimental account reader accepts SIGHUP from the trusted OS
operator. The experimental unit supplies ExecReload; no public HTTP control API
or scan-on-miss exists. One owned signal task calls bounded blocking refresh,
using existing queue/worker permits. Busy overload returns a refusal; the operator
must retry. Shutdown joins the owned task.

Refresh serializes scans, validates a complete bounded replacement before swapping
the index and keeps the previous index after an error. Individual file opens
still validate fresh metadata before/after open, so a retained index cannot
authorize deleting/missing/corrupt bindings. Total bindings, including pending,
are capped10000. No filesystem mutation or root-service restart is performed.

A red regression exposed the dupFD shared readdir cursor: the second scan was
empty. Independent directory open descriptions now support repeated scans.
Local32static-package tests plus fmt/Clippy passed; the real lab now expects
new-project/generation adoption via SIGHUP in the same process, pending CI.

This removes the reader restart requirement after a successful trusted reload.
It does not wire automatic root-storage notifications, add independent loop image
audit or remove the backend rust+account gate. Production remains Python.

Trusted reload acceptance:8c73ece / CI48985673919 passed19/19jobs. Mounted lab
reported trusted_reload=true and new_project_requires_restart=false, with
unchanged PID and all prior wrong-bind/foreign-account/generation protections.
No production reader/runtime activation or300site claim follows from this result.

## 2026-12-12 — automatic shared metadata notifications (experimental)

Root-pinned account metadata now supports opt-in inotify refresh with
`ZAWERTUN_STATIC_AUTO_RELOAD=1`. One owned loop coalesces events, retries bounded
worker contention, and stops serving if the watch is lost. Malformed manifests
cannot replace the verified index; fresh per-file fences remain mandatory.
Default manual SIGHUP mode and production backend gate remain unchanged.
Local static tests, fmt and strict Clippy checked; real mounted automatic
adoption is added to the existing hosted CI lab and awaits its result.
This does not establish 300-site capacity or activate the production reader.

## 2026-12-12 — static systemd shutdown

Experimental static executable now handles systemd SIGTERM through its owned
shutdown path. The mounted CI lab requires successful exit and socket removal;
local binary SIGTERM fixture and Clippy passed. Experimental configuration,
sandbox assumptions and manual/automatic reload rollback are documented in
infra/experimental/README.md. Full systemd/SELinux acceptance remains separate.

## 2026-12-12 — account quota target 512 MiB

Per latest user decision, new backend/root/account-pool defaults agree on
512 MiB total per account, shared rather than split between projects. Existing
explicit configuration, project-count limits and real 1200-MiB images are
preserved. Regression verifies reading legacy metadata and refusing implicit
quota changes; 33 storage/policy and 10 migration tests passed. Existing pools
require verified offline migration before the new physical quota applies.
300 new pools need 150 GiB; unchanged 120-GiB platform budget admits 240.

## 2026-12-12 — agreed disk policy: 512 MiB / 160 GiB

Latest user decision sets new account pools to 512 MiB and the default global
active-storage ceiling to 163840 MiB (160 GiB). Three hundred new pools reserve
150 GiB. Keep 5-GiB minimum host reserve and actual disk allocation checks;
this is a storage budget, not proof of whole-platform 300-site throughput.
Explicit existing installation policies/images are not silently migrated.

## 2026-12-12 — quota assessment and CI regression

Added a read-only offline assessment CLI for existing account pools: protected
existing locks, real mount/binding checks, pending-state fences, block/inode
usage and conservative backup/staging space. It never resizes or publishes and
always reports ready_for_migration=false. Six new unit tests pass; actual shrink
and rollback remain unimplemented/unaccepted. No production changes.
CI48987448132 and48987511210 ended18/19: legacy 1200-MiB fixture assumed the old
default. Fixed fixture with an explicit legacy limit, retaining ENOSPC/remount
assertions and restore under the new512default. Hosted reader lab also requires
controlled nonzero exit/socket cleanup after watch loss. New CI result pending.

## 2026-12-12 — CI quota/default and watcher acceptance

CI48987822573 for1c9b7c7 completed19/19success. Real shared ext4 lab confirms
1GiB+10MiB unequal usage, kernel ENOSPC, separate-account writes and remount;
legacy migration rollback and shared backup roundtrip also pass. Reader lab
confirms automatic/SIGHUP reload, generation fences, SIGTERM and controlled
error/socket cleanup on watch loss. Backup marker explicitly retains
full_stack_restore=false and reader production_ready=false. Six assessment
unit tests pass locally, including subsequent competing/hardlinked lock checks.
No existing pool was shrunk and no production services/configuration changed.
Next storage gate is copy-only shrink experiment plus durable publication and
verified rollback, not metadata editing or live image truncation.

## 2026-12-12 — copy-only ext4 shrink experiment (CI pending)

Added hosted-only disposable lab for original1200MiB → verified512MiB copy.
The original is retained, read-only/no-journal-replay mounted for rollback
verification and SHA256 checked unchanged. Two project UIDs, content, modes,
file/directory xattrs, symlink targets and hardlink relationships are checked
independently; old tree_sha alone does not cover xattrs/hardlink topology.
A separate600MiB payload must refuse shrink, without truncation. Geometry is
bounded/strictly parsed after resize and before clone-only truncation, even
under Python optimization. Three local parser tests passed. Real ext4 results
await CI; no production migrator, journal publication or server changes.

## 2026-12-12 — real copy shrink accepted

CI48988424910 at20dd9b2:19/19success. Disposable real ext4 lab confirms1200→512MiB
copy shrink, two project UIDs, content/attributes/hardlinks, unchanged original
SHA256, read-only rollback and oversized refusal. Inode numbers are explicitly
not guaranteed. Existing shared ENOSPC/remount, legacy migration rollback,
backup roundtrip and lost-watch shutdown tests remain green. This is not a
production migrator or full-stack restore/300-site benchmark. No live images,
services, configuration, DNS or secrets changed. Next: durable publication
journal, interrupted-state recovery and operational migration/rollback acceptance.

## 2026-12-12 — durable quota intent and backup fence (CI pending)

Added root-only account-quota-copy-v1 journal using existing service/writer
locks and .account-migration.pending. Strict bounded duplicate-free JSON,
source+manifest+candidate hashes, transaction/generation CAS, monotonic phases,
exclusive create, file/directory fsync and atomic replacement. Interrupted
publication preserves pending+temporary and refuses inspection; abort retains
fence. No image operations, quiescence verifier, clear/finalizer or public CLI.
Backup now rechecks migration fence after acquiring writer lock; race reproduced
against previous code and regression passes with fix. Local11journal+1capture
+3geometry tests passed; real abrupt-process/reopen/partial-temp root test added.
Shrink failure also verifies600MiB payload digest and project metadata intact.
No production changes; full actual migration/rollback remains a separate gate.

## 2026-12-12 — durable intent accepted in real CI

CI48989261712 at81b8f4f:19/19success. Hosted real ext4 lab confirms abrupt
journal-writer exit retains the fence, verified intent reopens in a new process,
and partial replacement refuses inspection without deleting pending/temporary.
Copy shrink/readonly rollback/source SHA and oversized600MiB content preservation
pass. Existing backup roundtrip and reader shutdown checks remain green.
Backup capture race regression was reproduced before fix; capture now rechecks
fence under writer lock. No production changes. This proves intent durability
within process/crash fixture scope, not power-loss recovery or image publication.
Next gates: versioned full metadata inventory, actual image/config/DB publication,
interrupted-state recovery, trusted quiescence/global backup lock and finalizer.

## 2026-12-12 — fenced image publication (CI pending)

Added offline publication library owning backup→broker→writer locks. It checks
known consumers stopped, no loop mappings, private files, exact sizes/hashes and
ready owner/generation/bindings. Image renames cannot overwrite destinations;
old source image and raw manifest are retained. Resume classifies prepared,
old_retained, candidate_active and manifest_published, refusing ambiguity.
Observed files/directories are fsynced again on resume before journal advancement,
including the crash gap after metadata rename before directory fsync. Fence is
never cleared; no DB/config updates, rollback, service start or production CLI.
Local26quota tests pass (9publication). Hosted ext4 lab now kills child writers
after each image rename and metadata replacement, then resumes/verifies both
new and retained filesystems. Real CI result pending. No production changes.

## 2026-12-12 — real fenced publication accepted

CI48990428728 atcbc18c1:19/19success. Real ext4 fixture confirms fresh-process
resume after old/candidate image renames and metadata replacement, idempotent
publication, retained source/raw manifest and read-only new+retained filesystem
verification. The final state remains fenced. Journal/shrink/oversized-content,
backup roundtrip and reader shutdown fixtures remain green. No production changes.
Local26quota tests include9publication cases and metadata-directory durability
before published intent. Remaining gates: actual rollback protocol, complete
versioned inventory, DB/config coherence, full operational quiescence/recovery
and a verified finalizer. No CLI, service activation or fence removal added.

## 2026-12-12 — rollback and PostgreSQL reconciliation (CI pending)

Filesystem rollback now has durable rolling_back/rolled_back intent, inverse
no-overwrite renames, exact raw-manifest restoration and resume barriers. Both
images/fence remain. Root lab adds three reverse abrupt-exit boundaries and
read-only verification of restored source and retained candidate. Local34quota
unit tests passed. No service activation, config/DB mutation by rollback library.
Separate pure PostgreSQL library builds bounded narrow owner/project/request
CAS plans and updates only quota values. Apply/rollback use capacity advisory
lock and append-only transaction/hash audit markers for lost-ack replay. Auth
secrets and request prose are excluded. Dedicated disposable PG fixture added;
local TypeScript check passed, real PG results await CI. Actual orchestration
still must keep backend stopped, phase PG separately from all-Docker-off FS
operations, and coordinate uniform global config and unallocated reservations.
No production changes.

## 2026-12-14 — quota configuration planning and confirmed reconciliation

CI 48991922139 at eb940e7 completed 20/20 successfully, including the
PostgreSQL quota reconciliation fixture and real ext4 reverse crash/resume lab.
Rollback preserved both images, exact source manifest and the migration fence.
Added a pure bounded configuration planner for account 512 MiB / platform
163840 MiB. Non-target environment bytes and secrets remain unchanged; plan
repr/errors exclude raw configuration. Legacy omitted disk reserve remains
5120 MiB with explicit provenance flags; mismatched effective reserves fail.
Ten planner tests passed locally. No configuration application, fence removal,
service activation or production changes. Remaining: protected config publication,
unallocated-owner reservations, coherent maintenance orchestration and finalizer.


## 2026-12-14 — unallocated owner reservation reconciliation (CI pending)

Added a separate version-2 offline PostgreSQL plan/API for owners with no root
pool and no projects. It requires exact bounded root absence evidence tied to
owner, transaction, source quota and source config SHA; this supplied evidence
is not independently attested by SQL. No synthetic empty manifest is created.
Existing version-1 allocated-owner plans stay compatible. Shared full-set CAS,
short locked transactions, distinct append-only audit markers and rollback
preserve terminal history. Active request project links or any new project
refuse migration. Local TypeScript and malformed-evidence unit test passed;
extended concurrent PostgreSQL fixture awaits CI. No production changes.


## 2026-12-14 — all-owner cutover consistency gate (CI pending)

Added a pure bounded validator comparing complete caller-supplied root and DB
owner inventories against a recomputed configuration plan. Exact user/project
sets, binding UIDs, generations, target quotas and approved reservations must
agree. Already-512 owners use explicit unchanged variants without fabricated
mutation IDs. Physical admission counts each allocated pool or unallocated owner
with approved reservations once, not every project/request. Mixed old pools,
stale quotas, mismatched absence evidence and over-budget reservations refuse.
Twenty config/cutover unit tests passed; backend regression suite 200/200 passed.
The result always states readiness=false and attestation_verified=false. Input
completeness/freshness and supplied plan hashes are not independently proven.
Current single-owner intent cannot orchestrate multi-owner global cutover; a
batch-wide fenced protocol and protected config publication remain required.
No production changes; server is temporarily powered off by the user.


## Batch quota journal

One protected pending file now holds up to 512 pool intents. Every owner must
finish copy verification before publication starts. Only one owner can be
publishing or rolling back at a time. Reverse recovery prevents further forward
transitions. The original single-owner format remains available and rejects
batch records. No operation here removes the maintenance marker.

38 local quota tests passed. The two-owner test interrupts publication of the
second image and rolls both owners back using small files with mocked authority.
The hosted fixture adds a child-process exit with 300 journal records. That
count measures metadata handling only. SQL and config activation, independent
inventory checks and final service recovery still require integration.

## Offline configuration and SQL recovery

Keep the runtime and all other writers offline across image publication,
SQL reconciliation and config activation. An applied SQL batch alone is
insufficient to resume serving projects. Follow the [offline sequence](SHARED_ACCOUNT_STORAGE.md#offline-sql-and-configuration-sequence)
and retain the maintenance marker until independent validation is available.

## Runtime activity admission

The experimental in-memory activity book now admits at most 32 entries
per owner, 16 per project and 256 total. Expiry and admission share the
same lock. These limits apply across activity kinds. They do not prove
that all live consumers renew their leases or drain after a manager crash.

## Terminal ownership

The [private terminal bridge](RUNTIME_EXECUTABLE.md#managed-terminal-transport)
claims a terminal lease exclusively before creating the fixed shell. The Rust
listener accepts up to 32 concurrent sessions and drains accepted work after
shutdown. An unconfirmed process remains protected against automatic stop.
The normal backend entry point still selects the legacy path.

## Wznowienie po przerwaniu odtwarzania

[Diagnostyka po awarii](RUNTIME_EXECUTABLE.md#fenced-restart-diagnostics)
rozróżnia zatrzymany projekt i zapisane żądanie zatrzymania nadal działającego
PHP. Drugi przypadek blokuje aktywację. Po inspekcji kontenerów SQLx ponownie
sprawdza cały zbiór intencji jednym zapytaniem. Powiązania projektów, sieci
i SFTP są indeksowane według UUID podczas weryfikacji. Nie zmierzono wpływu
tej zmiany na czas restartu serwera docelowego.

## Procesy po zamknięciu terminala

Przed zatrzymaniem kontenera PHP Rust sprawdza także
[procesy w tle](RUNTIME_EXECUTABLE.md#background-processes-before-a-php-stop).
Odmowa zatrzymania zachowuje przydział zasobów. Pozostałe projekty nadal
mogą przejść w stan uśpienia. Zmiana dotyczy eksperymentalnego adaptera.

## Wybudzanie kontenera przez HTTP

W izolowanym teście pierwsze żądanie GET uzyskuje rezerwację HTTP przez
gniazdo Unix i uruchamia kontener PHP. Po ręcznym zatrzymaniu nowa próba
nie uzyskuje dostępu, nawet gdy klient nadal widzi stary stan projektu.
[Opis testu i ograniczenia](RUNTIME_EXECUTABLE.md#private-http-wake-and-drain).

### 2026-12-14 — PHP forms on the private gateway

The managed HTTP lease now covers signed project sessions and opt-in small
form submissions. Uploads finish before acquisition. An uncertain upstream
failure never replays the POST or confirms completion. See the
[private session and form contract](RUNTIME_EXECUTABLE.md#project-sessions-and-opt-in-school-forms).

See also [same-origin redirects and logout](RUNTIME_EXECUTABLE.md#local-redirects-and-logout).

### Manual stop during a PHP response

The disposable Docker job holds an authenticated PHP request across manual
stop with two terminal shells attached. After two supervisor sweeps the
first shell releases PHP. The lab requires HTTP 200 and another two sweeps
with only the terminals active. Nine authorized relays must complete.
Run 49366234856 passed on e789817. This covers the private bridge only.

## 2026-12-15 — Docker lab and admission pressure

The first run at 571b980 reported ResourceDenied for the full 60-second
restart window after compilation. The log did not identify a specific
resource. The lab now builds the test binary with one Cargo job before
image preparation and reports host PSI, load, available memory and cgroup
limits before the test and on failure. The PHP start still goes through
the same ledger and pressure policy with the same 60-second deadline.
A hosted runner result does not establish capacity on the target HDD.

## 2026-12-15 — Private PHP gateway composition

`openRuntimeGateway` accepts a dedicated PostgreSQL route reader, separate
private directories for the manager and gateway, and the school base
domain. It verifies both manager sockets before binding. The SQL startup
check requires zh_route_reader, no inherited roles, statement_timeout
between 1 and 3000 ms, public schema resolution and only the routing
columns on public tables. The disposable lab grants are in
`scripts/test-runtime-docker.sh`. Keep the pool dedicated throughout the
listener lifetime and close it after awaiting gateway.close(). Recheck
permissions on each restart. The check is not continuous role monitoring.

The hosted Docker test requests the panel host and the PHP project over
the gateway Unix socket. Registration, route generation and the PHP reader
share the same reserved labels. Forms and uploads remain opt-in. The
production edge still requires exclusive runtime handoff and a separate
private socket access design for Caddy before traffic can be switched.

## Awaria po zatwierdzeniu zatrzymania

Drugi przebieg test-runtime-docker.sh w GitHub Actions tworzy osobny
projekt, bazę i katalog gniazd. Klient Node uzyskuje rezerwację HTTP
i żąda ręcznego zatrzymania przez prywatne API. Po odpowiedzi draining
test wyklucza drugiego zarządcę, przerywa pierwszego przez SIGKILL
i sprawdza blokadę po restarcie. Odczyt SQL i stanu Dockera musi
rozpoznać niezakończone zatrzymanie bez zmiany procesu PHP. Test
sprawdza też tożsamość znacznika awarii i stan towarzyszącego SFTP.
Nie potwierdza odtworzenia sesji, wznowienia zapisu ani restartu hosta.
Nie uruchamiać na działającej instalacji.

## Odzyskanie nadal działającego PHP

W trybie laboratoryjnym `--audit-running-recovery` proces przejmuje blokadę
zapisu i wymaga zachowanego znacznika awarii. Sprawdza uruchomiony kontener
PHP, stan enabled w PostgreSQL oraz zatrzymany kontener SFTP. Odtwarza
rezerwację z rzeczywistych limitów w tym samym rejestrze zasobów, którego
używa zwykły start. Po rekonstrukcji sprawdza ponownie skład środowiska,
konfigurację kontenerów, sieci, uprawnienia i znacznik awarii. Kończy pracę
bez otwierania gniazd sterujących i bez usuwania blokady ponownego startu.

W osobnej próbie CI klient uzyskuje rezerwację HTTP bez żądania zatrzymania.
Po SIGKILL weryfikowane są PID, czas startu, tożsamość kontenera i odpowiedź PHP.
To test jednego projektu z odłączonym klientem. Nie odtwarza sesji użytkowników
i nie uprawnia do włączenia zarządcy w produkcji.
