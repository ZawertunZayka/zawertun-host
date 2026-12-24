## 24 grudnia 2026 — Bramka PHP

- [x] Ograniczony czas wybudzenia, równoległa inspekcja i zwrot miejsca po odmowie wydania dzierżawy.
- [x] Scenariusz automatycznego uśpienia i dwóch równoległych żądań w jednorazowym środowisku Docker.
- [ ] Pełne 600 s bezczynności i fala żądań do wielu projektów na izolowanym serwerze z limitem 4 CPU i 13 GiB.

## 24 grudnia 2026 — WordPress

- [x] Instalacja z lokalnego obrazu, weryfikacja ZIP, limit bazy wspólny z panelem i próba zapisu szkicu po restarcie.
- [ ] Pełna próba przez panel szkolny, Caddy i TLS na dwóch kontach, z aktualizacją kopii ucznia i odtworzeniem poprzedniej wersji.
- [ ] Pomiar równoległej pracy klasy na reprezentatywnym dysku przed zwiększeniem dostępności.

## 19 grudnia 2026 — Usługi po restarcie

- [x] Trwałość danych PostgreSQL i MariaDB oraz wykonanie PHP-FPM na VM po odtworzeniu pul.
- [ ] Pełna ścieżka przez Caddy, API, docelowy obraz PHP i bazy użytkowników po restarcie.

## 19 grudnia 2026 — Restart Ubuntu

- [x] Cztery rozruchy KVM, 300 pul ext4, odmowa startu z blokadą i odtworzenie odczytu przez Docker.
- [ ] Pełna instalacja z panelem, bazami i PHP po restarcie na reprezentatywnym dysku.

## 19 grudnia 2026 — Anulowanie przed zapisem SQL

- [x] Wznowienie poprzednio aktywnych kontenerów po sprawdzeniu oryginalnych montowań i tras.
- [x] Scenariusz anulowania i ponownej migracji tych samych dwóch projektów w CI z brokerem PHP/SFTP.
- [ ] Próba na osobnej instalacji Ubuntu z pełnym restartem systemu i usług.

## 16 grudnia 2026 — Powrót po przerwie

- [x] Kontrola aktywnych PHP i SFTP oraz odtwarzanie przez broker.
- [x] Test aktualizacji reguł w osobnej sieci IPv4 i IPv6.
- [ ] Pełna próba zatrzymania i wznowienia na osobnej instalacji Ubuntu.
- [ ] Pomiar czasu zimnego startu 300 pul na dysku HDD.

## 16 grudnia 2026 — Aktualizacja brokera

- [x] Próba atomowej wymiany i wycofania na izolowanej kopii skryptów Ubuntu.
- [ ] Przełączenie po pin w oknie serwisowym i weryfikacja rzeczywistego
  quota-status po zakończeniu migracji.

## 16 grudnia 2026 — Migracja szkolna

- [x] Rozróżnienie odrzuconych i nierozstrzygniętych startów PHP.
- [x] Tryb testowy 300 wspólnych pul w profilu mieszanym.
- [x] Osobna ścieżka anulowania publikacji obrazów przed SQL apply.
- [ ] Okno serwisowe, przełączenie istniejącej puli i odbiór brokera.
- [ ] Próba pełnego stosu na osobnej VM przy 4 CPU i 13 GiB RAM.
## 16 grudnia 2026 — Odbiór

- [x] Odzyskanie rezerwacji działającego PHP w odizolowanej próbie po SIGKILL.
- [x] Kontrola niezmienionych obrazów w partii mieszanej i test odczytu restic.
- [ ] Pełne odtworzenie z niezależnego repozytorium i odbiór po migracji.
- [ ] Próba ruchu szkolnego i osobna próba przeciążenia całej instalacji.

## Aktualne priorytety — 14 grudnia 2026

- [x] Nowe defaults: 512 MiB na konto i 160 GiB globalnego budżetu; jawna konfiguracja istniejących instalacji zachowana.
- [x] Automatyczne root metadata notifications i SIGTERM dla eksperymentalnego Rust reader; produkcyjny gate bez zmian.
- [x] Read-only offline preflight istniejących pul; sześć testów odmowy/bezpieczeństwa.
- [x] Copy-only shrink1200→512MiB w hosted CI48988424910; originalSHA/readonlyrollback/oversizedrefusal.
- [x] Root-only trwały journal intent, abrupt exit/reopen/partial-temp refusal; CI48989261712.
- [x] Backup capture ponownie sprawdza fence pod writer lock; odtworzona regresja naprawiona.
- [x] Fenced publikacja obrazu/manifestu i resume po rename; real ext4 CI48990428728, bez aktywacji konsumentów.
- [x] Filesystem-only rollback z realnym reverse crash/resume i PostgreSQL CAS apply/rollback; CI48991922139 (20/20).
- [x] Pure plan konfiguracji 512/163840 MiB, bez zapisu sekretów lub aktywacji usług.
- [x] Osobny offline PostgreSQL plan dla kont bez puli: absence evidence, CAS/replay/rollback, bez fikcyjnego manifestu.
- [x] Pure all-owner cutover consistency i budżet rezerwacji liczony raz na konto; readiness zawsze false.
- [x] Wspólny dziennik migracji, odwracalna zmiana obu plików konfiguracji i transakcja PostgreSQL dla jednolitych kwot.
- [x] Zachowanie istniejących pul 512 MiB w transakcji zmniejszającej większe pule z jednego wspólnego limitu.
- [ ] Niezależna weryfikacja kompletu danych, wznowienie po restarcie i końcowy odbiór migracji.
- [ ] Pełny systemd/SELinux/AppArmor odbiór reader i niezależny backing-image audit przed produkcyjnym przełączeniem.
- [x] Prywatna obsługa terminala w Rust z kontrolą tożsamości procesu i ograniczeniem liczby połączeń w środowisku testowym.
- [x] Odzyskanie zatrzymanego projektu w środowisku testowym po SIGKILL czytnika z zachowaniem blokady.
- [ ] Przerwanie podczas zmiany stanu Dockera, pełny restart hosta i przywrócenie obsługi po niezależnej weryfikacji sesji.
- [x] Odroczenie zatrzymania przy dodatkowym procesie w kontenerze PHP po zamknięciu terminala w środowisku testowym.
- [x] Test wybudzenia PHP przez GET i odmowy nowego żądania podczas ręcznego zatrzymywania.
- [ ] Połączenie odczytu SQL i transportu HTTP w izolowanej bramie, obsługa sesji, własnych domen, formularzy i przeciążenia.
- [ ] Wyłączne zarządzanie Dockerem w instalacji docelowej, obsługa HTTP, SFTP i zadań w tle, trwałe śledzenie procesów potomnych oraz odtworzenie po awarii.
- [ ] Pełny stos 200 static + 100 PHP, testy HDD/60min/soak oraz odtworzenie i offsite backup.

Starsze sekcje poniżej dokumentują etapy; wyniki i ograniczenia bieżącego HEAD są w STATUS.md.

# Plan wydania ZSTI Host v1.0

## Wspólna kwota konta — kolejność integracji

Rdzeń shared pool i realne kernel/remount testy są ukończone dla eksperymentalnego zakresu. Przed przełączeniem publicznego konta: połączyć root locking z legacy, wprowadzić prywatną mapę storage mode/generation do backendu i atomowego admission, raportować faktyczne account usage, dodać archive/delete oraz pełny backup/restore. Następnie przetestować migrację legacy obrazu ze sprawdzeniem zawartości i rollback przed publicznymi zapisami. Nie zastępować tego samym licznikiem UI lub per-upload sprawdzaniem rozmiaru.


## Recovery gate — 7 grudnia 2026

Trwały crash fence zaimplementowany w restricted executable. Następne kroki: niezależny protokół drain/recovery rzeczywistych consumers, trwała identyfikacja aktywności, ciągły service lifecycle i kontrolowany handoff. Sam marker celowo blokuje automatyczne wznowienie niepewnego writera; nie rozwiązuje jeszcze bezobsługowego recovery produkcji.


## Zaktualizowana kolejność po approved source — 7 grudnia 2026

Approved PHP source, read-only CLI audit i bounded fresh start guard są zaimplementowane. Potwierdzić realny CI najnowszego executable z tym guardem; następnie domknąć dynamiczną konfigurację/multiple images oraz continuous lifecycle i kontrolowany handoff. Nie przenosić ruchu produkcyjnego przed rzeczywistymi leases i niezależnym recovery. Wcześniejszy punkt „połączyć prywatną konfigurację PHP” został wykonany w restricted lab, nie oznacza jeszcze produkcyjnej aktywacji.


## Najbliższe zależności — 7 grudnia 2026

1. Potwierdzić realny mixed-fleet CI po poprawce faktycznej wersji Docker API.
2. Połączyć prywatną generacyjną konfigurację PHP z Rust snapshot/verification; bez automatycznego zaufania legacy kontenerom.
3. Zakończyć ciągły service lifecycle, wyłączność writera i konsumowanie activity leases przez gateway/SFTP/terminal.
4. Zbudować niezależny recovery dla pending/uncertain, sprawdzić backup/restore/rollback nowych metadanych.
5. Końcowy pełnostosowy test 300 witryn, HDD, 60 minut i soak; obecne CI nie potwierdza tej pojemności.


## Połączenie aktywności — 6 grudnia 2026

Zrealizowano prywatny protokół aktywności i jego użycie w realnym executable lab. Do wykonania pozostają rzeczywiści consumers: gateway HTTP, SFTP, terminal i file/build/background; zapis/odtworzenie utraconych activity identities oraz pełny production service lifecycle/handoff. Długie capacity/soak/HDD testy nadal odłożone do końcowego odbioru.

## Runtime integration — 6 grudnia 2026

Połączono istniejące komponenty w rzeczywistym, restricted CI executable oraz dodano prywatny API enable/stop. Kolejne zależności production: pełna niezależna polityka companions/net2ftp i wszystkich obrazów, bezpieczne dynamiczne odświeżanie inventory, ciągły service lifecycle, protokół leases HTTP/SFTP/terminal/background oraz autoryzowane backend integration. Sprawdzenie pojedynczego disposable PHP nie zamyka żadnego z tych remaining gates.

## Najbliższy zakres wykonawczy — 6 grudnia 2026

Zrealizowano SQLx źródło PHP i przypięcie polityki uruchomienia do zatwierdzonego obrazu oraz konfiguracji projektu. Dalej: połączyć pełne polityki PHP/SFTP/net2ftp w VerifiedFleet, niezależne quiescence i przekazanie writera, następnie rzeczywisty supervisor i leases gateway. Długie testy wydajności i pełny odbiór pozostają etapem końcowym; przy zmianach wykonywane są krótkie testy danego komponentu oraz istniejące automatyczne CI.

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


Next concrete executable dependency: persist independently approved resource/image/network metadata and validated SFTP configuration through real provisioning/deletion, then expose a bounded consistent SQLx inventory snapshot. Legacy adoption and old Node terminal/daemon drain remain explicit gates; do not activate from Docker metadata alone.

## Shared runtime writer protocol — 2026-12-06

Working on release stage1: legacy broker now has the shared writer protocol in source/Compose. Rust executable assembly remains unfinished. Required next: independent trusted policy collection, staged startup/readiness/reconciliation, create/delete inventory refresh and a handoff proving disabled legacy writers/restart policies plus quiescent daemon/session operations. Do not equate lock release with a completed handoff.


## Idle supervisor / durable commands — 2026-12-06

Integrated the idle supervisor with the durable command boundary and closed background-stop fence races. Full executable/legacy-writer handoff, trusted policy collector, gateway/session integration,300-site/soak/crash/restore acceptance remain unfinished. No production activation.


## Durable runtime commands — 2026-12-06

Implemented durable manual command boundary and pre-CAS wake/lease fencing. Sole-writer executable, trusted deployment policy collector, gateway/session integration, full300-site/60-minute/restore acceptance remain open. No production activation.


## Runtime startup integration — 2026-12-04

PreparedRuntime composition implemented and unit/integration tested. Next: independently trusted policy collector, production sole-writer handoff, durable command handling and gateway/session leases. The executable remains read-only. No300-site acceptance claim.


## Aktualizacja 2026-12-04: wnioski / inventory

Zrealizowano moduł wniosków i UI oraz transakcyjne rezerwacje z bezpiecznym provisioning retry. Dodano ograniczone Docker discovery i pełną walidację grafu referencji PHP/companions. Następne zależności Runtime Manager: zaufany collector PostgreSQL/deployment, wyłączny handoff writera, integracja rzeczywistych leases i gateway. Wdrożenie i testy300/60min/backup-restore pozostają niezaliczone.


## Code-only release packages — 4 grudnia 2026

Dodano create/verify dla deterministycznego archiwum kodu z niezmiennego commitu i SHA-256 każdego pliku. Odczyt pochodzi z Git objects, nie z working tree; .env, live data/backups, caches, dependencies i historyczne versions są wyłączone. Verifier czyta nagłówki po512B i payload strumieniowo; odrzuca links/PAX/GNU/traversal, duplikaty, uszkodzenia i dodatkowe gzip/tar dane przed ich użyciem.13 testów offline przechodzi; pełny Python suite67 passed. CI dodatkowo buduje i sprawdza realny pakiet repozytorium. To integralność/provenance, nie podpis wydawcy; wymagany jest zaufany expected-sha256. Brak extract/deploy/rollback i brak zmian serwera.

## Fail-closed installer rollback — 4 grudnia 2026

Usunięto ryzyko zdjęcia firewall guards przy istniejącym managed runtime. Automatyczny host-config rollback jest ograniczony do przygotowania hosta PRZED próbą startu platformy. Start zapisuje marker przez bezpieczne deskryptory i fsync pliku/katalogu przed Docker/systemd. Po próbie startu, nieznanej fazie, obecności writer/managed/restartable containers lub niepewnym Docker inventory rollback odmawia przed zmianami. Nie usuwa kontenerów użytkowników.21 sandboxcases i istniejące testy Ubuntu przeszły; dodano je do CI. To nie jest pełny rollback aplikacji/bazy; nie testowano go na produkcji.

## Staged runtime recovery — 4 grudnia 2026

RecoveryPlan sprawdza pełną, stronicowaną listę intents PostgreSQL względem niezależnie zweryfikowanego inventory PHP, następnie odtwarza stan przez inspekcje Docker. Limity rozmiaru/cursorów i timeouty są obowiązkowe; błąd nie ujawnia częściowego controller i nie wykonuje start/stop/zapisówDB. Zablokowane konto otrzymuje lokalny ManualStopped bez nadpisywania trwałego intent. Wynik PendingRecovery nie udostępnia controller przed jawnym activate_after_quiescence: sesje przeżywające restart managera wymagają niezależnego wygaszenia/odtworzenia.11 nowych testów; lokalny Rust workspace169 passed,1ignored Docker opt-in. Rozszerzono też jawny test PostgreSQL o recovery; jego realny wynik wymaga osobnego joba CI. Pełny executable/collector/handoff nadal nie jest gotowy.

## Domknięcie ręcznego stop — 4 grudnia 2026

Supervisor rozróżnia idle sleep i dokończenie istniejącego manual stop. Po opróżnieniu HTTP/SFTP/terminal/background leases dokańcza stop bez czekania600s i bez ponownego narzucania starego desired state. Nowe wake pozostają zabronione do jawnego enable; nowszy enable nie jest cofany przez zaległy drain. Zatrzymanie już przyjęte do wykonania zachowuje blokady po timeout; enable jest kolejkowany za operacją. Dodano3 regresje, dotychczasowe testy zachowano. Biblioteka nie jest jeszcze aktywowana na serwerze.

## Potwierdzony realny Docker test — 4 grudnia 2026

Commit48582c0: oba CI runs47308200984/47308215285 zakończyły się success, w tym rust-docker-adoption. Rzeczywisty PHP HTTP działał przed i po Bollard stop/start, a kernel potwierdził UID/GID1000, no-new-privileges, seccomp i cgroups v2 memory128MiB/swap0/CPU0,25/PIDs64. Docker potwierdził OomKillDisable=None; poprawka obsługuje ten format bez zezwolenia na true. Walidacja sieci śpiącego kontenera przeszła bez rozluźniania NetworkID. To test jednego środowiska, nie pojemności300 ani całej izolacji.

Zebrano też read-only baseline fizycznego serwera: Ubuntu26.04.1, i5-4440/4CPU,13336MiB RAM, HDD465,8GiB, Docker29.10.1/cgroups v2. Nie zmieniano usług, danych, sieci ani konfiguracji. Instalacja /opt/zawertun-host nie ma metadanych Git; przed wdrożeniem wymagane są identyfikacja snapshotu, backup i sprawdzony rollback.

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

## Scheduler waiter admission — 4 grudnia 2026

- [x] Osobne limity callerów globalnie/per projekt przed await, telemetry i regresje anulowania bez zwalniania przyjętej pracy.
- [ ] Podłączyć licznik i overload odpowiedzi do prawdziwego gateway z osobnym limitem socketów i leases przez czas całego żądania.

## Kontrole zależności i frontend — 4 grudnia 2026

- [x] Poprawić faktyczny Monaco bundle (nie tylko npm metadata), zachować edytor i sprawdzić production workers/diagnostics/save.
- [x] Osobny skan OSV i guard braku aktywnego SQLite; wynik opcjonalnego advisory pozostaje jawny.
- [ ] Odebrać skan obrazów, pełny terminal/SFTP po aktualizacji i wydajność klienta na słabym sprzęcie.

## Zawertun Engine — cel 200 statycznych + 100 PHP, 4 grudnia 2026

- [x] Udokumentować docelowy pojedynczy węzeł, granice uprawnień i różnicę między limitem 30 PHP a faktycznym budżetem CPU/RAM.
- [x] Połączyć biblioteczny controller z guard PostgreSQL i ledger adapterem; dodać testy konkurencji, anulowania i retry po odmowie.
- [ ] Odebrać realny Docker inventory/recovery i wyłączne prawo mutacji; podłączyć durable commands i gateway utrzymujący leases.
- [x] HTTP Range/validators i przekazywanie przez backend, test rzeczywistego Unix socket; nowe static bez kontenera.
- [ ] SPA/error pages i cache/invalidation Static Engine; powtórzyć pomiary kolejek i keep-alive.
- [x] Atomowe limity 300/200/100 i domyślnie jeden projekt nowego konta, zgodna konfiguracja i testy konkurencyjnego tworzenia.
- [ ] Odebrać fizyczny budżet 160 GiB dla 300×512 MiB (150 GiB), osobno miejsca na system, bazy i backup/restore.
- [ ] Wnioski, rezerwacje zatwierdzonych miejsc, ich wygasanie i pełny panel pojemności.
- [ ] Porównać Docker ondemand z OCI oraz loop/ext4 z project quotas w VM, bez zmian filesystemu hosta.
- [ ] Odbiór 200+100 z HDD / ograniczonym storage, 60 min i soak; kompletne restore/rollback przed release.

## Gałąź rust-core — migracja etapami

- [x] Kopia Git i oddzielna gałąź; pomiar lokalny obecnego odczytu statycznego.
- [x] Workspace Rust, ograniczony odczyt i kolejka startów bez podłączenia do produkcji. Backend ma wyłączony domyślnie adapter Unix socket z testem procesu Rust.
- [x] Wstępny pomiar 300 syntetycznych statycznych katalogów w scope 4 CPU/13 GiB; przy 300 klientach wystąpiły 503, a pełny stos i HDD nie były częścią testu.
- [x] Eksperymentalny ledger cgroups i inspektor Bollard bez operacji sterowania; przed integracją wymaga pełnej kontroli brokera, odbioru z Dockerem i odzyskiwania stanu.
- [x] Opcjonalny magazyn desired state w PostgreSQL, transakcyjny CAS i stronicowy odczyt 300 syntetycznych rekordów w jednorazowej bazie; bez przełączenia produkcji.
- [x] Kooperacyjna blokada procesu, ograniczona kolejka round-robin per właściciel jako biblioteka oraz liczniki przyczyn 503 w Static Service.
- [ ] Podłączyć kolejkę per właściciel, ledger i desired state do jednego rzeczywistego procesu wykonującego operacje Bollard; odłączyć wszystkie wcześniejsze ścieżki zapisu i uzgodnić Docker restart policy.
- [ ] Bezpiecznie zmigrować istniejące wspólne pule kont 1200→512 MiB; wymaga kopii, kontrolowanej migracji offline, testu rollbacku i zachowania danych wszystkich projektów.
- [ ] Porównanie całych stosów na osobnej maszynie klasy docelowej: 300 kont, statycznych i PHP, mieszany ruch, CPU/RAM/HDD, RPS, p95/p99 i błędy.
- [ ] Weryfikacja kompatybilności pełnego brokera plików, zapisów, archiwów, remountu, SELinux i odtwarzania.
- [ ] Gateway PHP z kontrolą desired state, autoryzacją, pojedynczym cold startem i bezpiecznym idle stop; testy terminala, SFTP, długich żądań i awarii.
- [ ] Integracja mierników RAM, CPU i I/O z atomowym przydziałem zasobów; test przeciążenia i odmowy.
- [ ] Pełne API Axum/SQLx oraz Entra i zgodność bazy/sesji; przenosić komponenty po pomiarze i testach parytetu.
- [ ] Broker Docker/Bollard dopiero po odtworzeniu i przetestowaniu wszystkich ograniczeń obecnego brokera.
- [ ] Zweryfikowany instalator, migracja i rollback oraz testy AlmaLinux/Ubuntu przed osobną decyzją o wdrożeniu.

## P0 — stabilne MVP i granice uprawnień

- [x] Kopia Git i gałąź production-ready.
- [x] Błąd remount, generowanie sekretów i domyślny runtime PHP.
- [x] Rezerwacja dysku, quota aktywnych obrazów i odzyskiwanie nieudanego tworzenia.
- [x] Implementacja szkolnego Entra OIDC oraz wiązania istniejących kont.
- [x] Testy podpisów, claimów, jednorazowego callback i transakcji PostgreSQL.
- [ ] Odbiór rzeczywistego Entra po wymianie ujawnionego sekretu i zatwierdzeniu aplikacji przez szkołę.
- [x] Ograniczony runtime z usunięciem Docker Socket z backendu i testami protokołu.
- [x] Odbiór brokera z rzeczywistym Dockerem i SELinux w pełnym stosie na AlmaLinux VM.
- [x] Test izolacji dwóch użytkowników, ruchu do infrastruktury, ataków ścieżek/symlinków i limitu projektu w pełnym stosie.
- [ ] Test wyczerpania całej kwoty dysku hosta i automatycznego odzyskiwania.
- [ ] Rozwiązanie wspólnej kwoty fizycznej MariaDB.
- [x] Budżet archiwów na właściciela, odporny na wielokrotne tworzenie i usuwanie projektów.
- [ ] Bezpieczne uwierzytelnianie i CSRF net2ftp w odizolowanym iframe. Do odbioru funkcja jest wyłączona.

## P1 — najpierw Ubuntu Server, potem AlmaLinux 9 i Rocky Linux 9

- [x] Dodać osobny instalator Ubuntu Server 24.04/26.04 LTS z AppArmor, integracją iptables/DOCKER-USER i Docker Compose V2 2.40.3.
- [x] Przygotować instrukcję instalacji, kontroli, migracji i rollback dla Ubuntu.
- [x] Uruchomić testy planu, bramek wersji, składni skryptów i kolejności reguł zapory bez zmiany hosta.
- [x] Przetestować czystą bazową instalację, start usług, reboot recovery, loop mount i dzienną kopię z weryfikacją sum w oddzielnej VM Ubuntu 24.04.
- [ ] Dokończyć w VM testy izolacji ruchu kontenerów, pełnego restore migawki migracyjnej, Cloudflare Tunnel i rollback.
- [ ] Przed zmianami na obecnym hoście Ubuntu utworzyć i sprawdzić kopię projektów, uprawnień, domen, baz i kluczy.

- [x] Odbiór etapów prepare/start/check instalatora DNF, Docker Compose V2 i SELinux Enforcing na AlmaLinux 9.
- [ ] Pełny odbiór instalatora i reboot recovery na Rocky Linux 9.
- [ ] Próba montowań przed kontenerami i odtworzenia po reboot.
- [ ] Odbiór firewalld i cgroups v2.
- [x] Próba przeniesienia dumpów, obrazów projektów, kluczy SFTP i sekretów na czysty cel w AlmaLinux VM.
- [x] Pełny backup/restore na czystym celu w jednorazowej VM AlmaLinux (roundtrip v6).
- [ ] Powtórzyć roundtrip po zmianie kopii MariaDB na tenant-only dump z odtworzeniem ograniczonych kont z PostgreSQL.
- [ ] Test rollback aktualizacji na obu dystrybucjach.
- [x] Podstawowy CI, build frontend/backend i npm audit.
- [x] Wymuszony szkolny e-mail jako alternatywa oraz administrator TOTP.
- [ ] Test przeglądarkowy prawdziwego Microsoft, powiadomień i wylogowania.
- [ ] Świeży re-auth Entra dla samoobsługowego usunięcia konta szkolnego.
- [ ] Test adresu klienta i anty-spoofingu limitów przez Cloudflare Tunnel i Caddy.

## P2 — kompletność serwisu

- [ ] Weryfikacja i TLS własnych domen.
- [x] Zgłoszenia nadużyć bez konta, obsługa przez administratora i test kontroli ról.
- [x] Publiczna strona stanu usług i ograniczony czas prób zależności.
- [x] Usunięcie czatu, połączeń i push na żądanie operatora, z zachowaniem historii w istniejących bazach.
- [x] Zachowana pomoc z serwerowym limitem miejsca i liczby wiadomości.
- [ ] Przegląd regulaminu, podstaw przetwarzania danych uczniów i retencji przez operatora i prawnika.
- [x] Test transferu 20 MiB i sześciu równoczesnych logowań Argon2 w VM AlmaLinux (szczyt backendu 338 MiB przy limicie 384 MiB).
- [ ] Testy częściowego braku usług na rzeczywistej infrastrukturze.
- [x] Pełne scenariusze terminala, natywnego SFTP, MariaDB/phpMyAdmin, PHP i współpracy w izolowanym stacku.
- [ ] Scenariusze bota Telegram w pełnym stacku. Webowy Net2FTP pozostaje osobno zablokowany do odbioru jego nowej granicy uwierzytelniania.

## P3 — utrzymanie

- [x] Usunięcie identycznych kopii kodu przy zachowaniu unikalnej historii.
- [ ] Dalszy podział starszych, zagęszczonych komponentów.
- [x] Bazowe obrazy aplikacji i usług przypięte do digestów.
- [ ] Skanowanie obrazów, wersjonowanie pakietów i zweryfikowany proces odświeżania.
- [ ] Uzgodnione progi monitoringu i dobór limitu równoczesnych projektów do pamięci serwera.

Każde pole wymaga wyniku sprawdzenia. Odbiór nowego hosta i przełączenie istniejącego ruchu wymagają odrębnej autoryzacji operatora.

### Shared quota follow-up — 2026-12-09
- [x] Opt-in account API/UI; common usage instead of per-project allocation sum.
- [x] Offline single-legacy-image migration and prepublication rollback implementation.
- [x] Distinct shared backup format and strict restore validation implementation.
- [x] Green mounted migration/backup CI and matching root policy installer.
- [x] Authorized production account migration; postmigration backup verification recorded separately.
- [ ] Full-stack empty-target shared restore and Enforcing SELinux PHP/SFTP proof.

### 2026-12-12 product design milestone
- [x] Canonical DESIGN.md, shared AuthBrand, graphite/blue themes and live capacity.
- [x] Mobile/light/dark/contrast/request regressions and19/19CI.
- [x] Authorized app-only deployment and preservation of two existing static sites.
- [x] Experimental Rust shared-binding real-mount acceptance; backend gate remains.
- [ ] Production runtime handoff/gateway activity consumers and full300site load.
