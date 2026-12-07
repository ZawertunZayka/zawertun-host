# Audyt ZSTI Host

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


- OPEN executable-policy blocker: DB lacks durable independently approved companion policy and original SFTP key needed by the collector. Never mirror Docker Env into trusted policy. Node upgraded-session/accepted-daemon-work drain is also unproven; lock release is not readiness.

## Shared runtime writer protocol — 2026-12-06

Implemented a prerequisite for the open multi-writer finding: the new Node image uses the same kernel lock protocol as Rust, and competing startup cannot unlink the active socket. Five new interop/fork/metadata regressions and21 Node broker tests pass locally. Corrected CI47665350065 passes all16 jobs including actual image validation; the initial Rust fork/drop failure and correction are preserved in docs/test-results/shared-writer-2026-12-06.md. The overall sole-writer/executable/recovery finding remains OPEN; no deployed legacy image has been changed.


## Delta rust-core — 6 grudnia 2026

- Naprawiono: queued wake mógł wykonać start podczas oczekiwania manual CAS. Pre-CAS epoch/admission fence i regresja blokują stare queued wake oraz nowe leases przed zapisem.
- Naprawiono: idle/manual-drain supervisor ignorował command fence. Test przed poprawką zatrzymał oba chronione projekty; obecnie candidate i worker odraczają bez Docker. Akceptacja background stop jest atomowa z fence pod intent gate.
- Dodano: DurableCommands z ograniczoną liczbą zadań, CAS/audit, przetrwaniem rozłączenia klienta oraz zamknięciem admissions przy niepewnym commit/drift/deletion/local failure. Sealed recovery activation nie wydaje raw controller.
- Dodano: pojedynczy supervisor z tego samego inventory,6 nowych testów;214 lokalnych Rust tests i CI47663352675 dla f9e3212 przeszły. Rzeczywisty PostgreSQL potwierdził CAS/audit/recovery; Docker job jest testem regresji, nie pełnym testem300 witryn.
- Otwarte: zaufany policy collector, executable/sole-writer handoff, gateway i rzeczywiste leases, kernel/network isolation acceptance,300-site/soak/crash/backup-restore. Eksperymentalne mutacje nadal nie są włączone na serwerze.


## Delta rust-core — 4 grudnia 2026

- Naprawiono: nietransakcyjne count+insert school-email względem innych procesów rejestracji; oba tryby szkolne używają wspólnej blokady PostgreSQL. Potwierdzono realnym testem dwóch żądań na jedno miejsce.
- Naprawiono: nowe miejsca projektów liczone poza transakcją i na starym max_projects z sesji. Rekord creating i fresh owner/quota są teraz rezerwowane wspólnie; test dwóch pul /12 prób /2 miejsca przeszedł.
- Naprawiono: static route nie sprawdzała owner disabled/ban w tym samym odczycie, polegając na późniejszym zatrzymaniu projektów. Dodano join users i odmowę przed przekazaniem także conditional304.
- Naprawiono: DOMPurify wewnątrz gotowego Monaco bundle i stary callback Ctrl+S. Weryfikacja obejmuje emitowane JS i rzeczywiste funkcje production edytora, nie sam npm lock.
- Naprawiono: nieograniczeni duplikujący waiterzy scheduler; nowe limity384/64, RAII i regresje zachowują przyjętą pracę po anulowaniu klienta.
- Otwarte: pojedynczy właściciel wobec legacy broker/restart policy, realne inventory recovery, gateway/leases i niepewne operacje demona. Nie włączono eksperymentalnych mutacji w executable.
- Otwarte:300×500MiB przekracza120GiB budżetu obrazów. MariaDB ma osobny współdzielony obraz4GiB, nie twardą kwotę100MiB na bazę. Pojemność wymaga uzgodnienia z archiwami, kopiami i rezerwą wolnego miejsca, nie tylko podniesienia licznika stron.
- Jawny advisory: libsqlite3-sys0.37.0 z RUSTSEC-2026-0459 pozostaje w opcjonalnym lock SQLx, bez obecności w aktywnym grafie; CI blokuje jego włączenie. Nie oznaczono go jako naprawionego i nie zastępuje to skanu PHP/obrazów.
- Odbiór nadal otwarty: system wniosków, cache z poprawnym unieważnianiem, SPA/custom errors, pełne200+100/HDD/60min/soak, backup/restore po aktualizacji i finalny review bezpieczeństwa. Wyniki komponentów nie potwierdzają99,9% skuteczności całej platformy.

## Audyt przed migracją Rust — 2 grudnia 2026

- Backend nadal używa Fastify, bazy PostgreSQL i MariaDB; Entra jest już zaimplementowana i nie należy jej wyłączać podczas eksperymentu. Docker Socket jest w wydzielonym brokerze runtime, nie w backendzie.
- PHP-FPM używa `ondemand`, ale kontener nginx/FPM działa stale. Uśpienie i wzbudzanie wymaga bezpiecznego gateway, nowego modelu stanu oraz obsługi terminala, SFTP i zadań w tle.
- Python storage obsługuje cztery żądania jednocześnie; odczyt statyczny dzieli zasoby z innymi operacjami. Lokalny pomiar 300 syntetycznych katalogów wykazał odrzucenia przy konkurencji. Wyniki i ograniczenia: [baseline](docs/test-results/storage-baseline-2026-12-02.md) i [porównanie Rust](docs/test-results/static-rust-comparison-2026-12-02.md).
- Nowy odczyt Rust odrzuca pliki z hardlinkami. Nie oznacza to jeszcze ochrony całego istniejącego brokera: jego operacje zapisu, archiwów, mountu, uprawnień i race conditions wymagają odrębnego odbioru.
- HDD, 300 PHP, pamięć użytkowników baz, pełna pula dysku i ruch Entra nie zostały zmierzone na docelowym sprzęcie. Brak odrębnej VM blokuje potwierdzenie wymaganego obciążenia, nie jest dowodem gotowości.

Audyt rozpoczęto 1 grudnia 2026 z rewizji `4f95b605e1f473b79b8531e80cb7458302ebf28a`. Prace są prowadzone w gałęzi `production-ready`. Przed zmianami utworzono i zweryfikowano pełny Git bundle poza repozytorium.

## Inwentarz

| Obszar | Implementacja i ustalenia |
| --- | --- |
| API | Fastify 5, TypeScript, Drizzle, PostgreSQL. Dotychczasowe migracje są wykonywane przy starcie. |
| Panel | React 19 i Vite, polski interfejs, responsywny CSS, jasny/ciemny/systemowy motyw. Monaco i xterm ładowane osobno. |
| Projekty | PHP i statyczny Docker oraz lekki hosting statyczny przez broker. Domyślne PHP wskazywało niezaimplementowany wspólny runtime. Poprawiono wybór. |
| Dysk | Obrazy ext4, limit 4 GiB na projekt, 50 GiB na konto, 120 GiB aktywnych obrazów. Rezerwacja miejsca i zapas hosta są egzekwowane przez broker. |
| Docker | Sieć per projekt, odczytowy rootfs, RAM/CPU/PIDs i logi. Backend miał bezpośredni socket administratora hosta. Wydzielono ograniczony runtime. Backend korzysta wyłącznie z jego gniazda Unix; 25 testów integracyjnych na AlmaLinux VM potwierdziły izolację użytkowników, sieci, plików i runtime. |
| Bazy | PostgreSQL platformy i współdzielona MariaDB z odrębnymi użytkownikami i grantami per baza projektu. Globalny obraz MariaDB ma 4 GiB. |
| HTTP | Caddy generuje konfigurację z listy projektów. Cloudflare Tunnel korzysta z origin na loopback. Własne domeny mają model danych, pełnego przepływu weryfikacji i TLS brak. |
| Pliki | Operacje względem deskryptorów, O_NOFOLLOW, atomowy upload, ZIP z limitami liczby i rozmiaru wpisów. Broker wymaga dalszych prób przeciążeniowych. |
| Terminal | WebSocket, kontrola Origin i uprawnień, ponowna walidacja sesji. Polecenia działają w kontenerze projektu. |
| SFTP/net2ftp | Klucze SFTP, chroot, osobne kontenery i sieci net2ftp. Zdalny SFTP wymaga prywatnej ścieżki dostępu. |
| Logowanie | Nowy Entra OIDC z PKCE/state/nonce, trwałe tid/oid, kontrola członkostwa i grup. Alternatywa szkolnego e-maila. Oddzielny administrator i TOTP. |
| Współpraca | Uprawnienia JSON per członek projektu, odrębne kontrole widoczności i zarządzania. |
| Pomoc | Zgłoszenia wsparcia i Telegram admin. Na żądanie operatora usunięto czat użytkowników, połączenia audio i Web Push. Historyczne tabele pozostają w istniejących bazach. |
| Operacje | Compose, systemd, kopie lokalne i restic oraz instalator Alma/Rocky i odtwarzanie migracji. Etapy Alma prepare/start/check przeszły; pełny roundtrip, reboot i odbiór Rocky nadal trwają. |

## P0

- Potwierdzono `mount(ident)` z niezdefiniowanym identyfikatorem w brokerze. Poprawiono i dodano regresję.
- Nowy projekt PHP mógł powstać jako `shared_php` bez usługi PHP-FPM, bind mountów i przygotowania UID. Nowe projekty korzystają z implementacji Docker. Historyczne wpisy pozostają rozpoznawane do kontrolowanej migracji.
- Niepowodzenie tworzenia projektu pozostawiało sieć, obraz, kontener i rekord w stanie błędu. Dodano porządkowanie i wznowienie usuwania stanu tworzenia po restarcie.
- Bezpośredni dostęp backendu do Docker Socket umożliwiał przejęcie hosta po kompromitacji API. Dodano broker z walidacją pełnych szablonów, ograniczeniem pamięci i kolejki. 20 testów jego protokołu i polityki przeszło; odbiór prawdziwego Dockera i SELinux potwierdzony 25 integracyjnymi scenariuszami na AlmaLinux VM.
- Użytkownicy MariaDB mają wspólne fizyczne miejsce. Brak twardego limitu bajtów na pojedynczą bazę pozostaje blokadą dla otwartego niezaufanego hostingu.
- Archiwa mają oddzielną ewidencję i retencję. Dodano metadane powiązane z identyfikatorem właściciela oraz osobny budżet równy kwocie konta; przed archiwizacją usuwane są wyłącznie najstarsze archiwa tego samego właściciela. Stare, puste markery pozostają zachowane i nie są przypisywane automatycznie. Rezerwa 5 GiB nadal chroni host przed całkowitym wypełnieniem.
- Konieczny jest odbiór rzeczywistej izolacji sieci, montowań i SELinux w VM przed publikacją.
- Rzeczywisty roundtrip wykrył użycie `Volume.Name` po `docker.createVolume`, które w Dockerode zwraca obiekt z polem `name`. Powodowało to bind `undefined:/keys`, a w starszej instalacji mogło prowadzić do współdzielenia kluczy między projektami. Naprawiono oba warianty SFTP przez jawne nazwy UUID. Eksport migracyjny sprawdza rzeczywiste montowania i odmawia kopiowania starego współdzielonego wariantu bez kontrolowanej naprawy.
- Net2ftp w sandbox bez `allow-same-origin` nie wysyła cookie Strict przy kolejnym POST. Próba Chromium potwierdziła odmowę. Vendor nie ma wystarczającego CSRF, dlatego poluzowanie sandbox byłoby niebezpieczne. Funkcja pozostaje wyłączona w konfiguracji produkcyjnej do odbioru nowej granicy uwierzytelniania. Podstawowy menedżer plików i SFTP pozostają dostępne.
- Dawne hashe Argon2 z kosztem 64/128 MiB umożliwiały przeciążenie procesu API przez równoległą weryfikację. Dodano jeden aktywny job i ograniczoną kolejkę bez obniżania siły istniejących hashy. Odbiór rzeczywistego szczytu pamięci wymaga testu obciążenia w kontenerze.
- Terminal użytkownika był uruchamiany jako root wewnątrz kontenera i dziedziczył dodatkowe capabilities projektu. Zmieniono exec na UID/GID 1000 i usunięto capabilities z runtime projektu; pakiety instaluje wyłącznie ograniczony builder.

## P1

- Generator środowiska pomijał `PG_ADMIN_PASSWORD` i `ADMIN_DB_PASSWORD`. Generuje teraz komplet podstawowych sekretów, chroni plik i odmawia nadpisania.
- Archiwa usuniętych projektów zużywały aktywny budżet. Rozdzielono aktywne rezerwacje i archiwa, przy zachowaniu kontroli wolnego miejsca.
- Rzadkie obrazy dopuszczały nadmierne przydzielanie dysku. Nowe obrazy rezerwują bloki przed formatowaniem z `nodiscard`.
- Regresja podziału quota powodowała zajęcie całego konta przez pierwszy projekt. Przywrócono podział między dostępnymi slotami, z minimum 64 MiB i cap 4 GiB.
- Brakowało odzyskiwania hasła, kontroli sesji i administratora TOTP. Dodano implementację oraz testy transakcji i replay.
- Rejestracja była otwarta, a weryfikacja poczty domyślnie pomijana. Publiczna rejestracja jest zamknięta. Szkolny wariant e-maila zawsze wymaga potwierdzenia.
- Brakowało CI. Dodano sprawdzanie typów, build, testy, audit npm i PostgreSQL integration.
- Kopie miały retencję 48 godzin. Domyślna retencja wynosi 7 dni, dodano opcję szyfrowanego wysyłania restic i przygotowanie migracji.
- Audyt npm wykazał krytyczną zależność `cross-spawn`, wysoką `zod` i kolejne problemy w Fastify, fast-uri, Nodemailer i DOMPurify. Zaktualizowano locki. Ostatnie sprawdzenie production dependencies obu aplikacji zwróciło 0.

## P2

- Dodano publiczną stronę stanu, zgłoszenia nadużyć i obsługę administracyjną. Testy PostgreSQL sprawdzają prywatność zgłoszeń i kontrolę ról. Pełny przepływ weryfikacji własnych domen nadal pozostaje do realizacji.
- Czat i połączenia usunięto na żądanie operatora. Pozostawiona pomoc ma transakcyjny limit miejsca i liczby zgłoszeń. Test równoczesnych zapisów potwierdza jego egzekwowanie.
- Operacje administracyjne PostgreSQL są szerokie. Panel administratorski i klucze szyfrowania muszą pozostawać ograniczone do operatora.
- Konto utworzone wyłącznie przez Entra nie ma lokalnego hasła, a obecny endpoint samodzielnego usunięcia wymaga hasła. Potrzebny jest świeży, celowy re-auth Entra dla operacji destrukcyjnej albo audytowany proces administratora; nie wolno dodawać fikcyjnego hasła szkolnego.
- Poprawność adresu klienta i limitów żądań za ścieżką Cloudflare Tunnel → Caddy → backend wymaga testu anty-spoofingu. Do czasu odbioru nie należy zakładać, że dowolny `X-Forwarded-For` odpowiada uczniowi.
- Kolejka mutacji w pamięci zakłada pojedynczą instancję backendu. Poziome skalowanie wymaga blokad bazy w każdym liczniku zasobów.
- Globalny limit JSON wynosił 29 MiB dla każdej trasy. Zmniejszono go do 64 KiB, duże pliki mają osobne limity i pojedynczy slot przed parsowaniem. Dodano timeout częściowych uploadów oraz test zwalniania slotu po 408.
- Jednorazowe odświeżenie Caddy mogło nastąpić przed jego startem. Dodano ponawianie początkowej konfiguracji.
- Tworzenie sekretu net2ftp wymagało chown mimo odebrania backendowi CAP_CHOWN. Usunięto tę zależność bez rozszerzenia capabilities.
- Główne pliki panelu i routingu są mocno zagęszczone. Nowe logowanie wydzielono do modułów. Dalszy podział powinien zachować kontrakty funkcji i UI.

## P3

- W historii repozytorium występowało wiele kopii źródeł. Zachowano unikalne historyczne pliki w `versions/`, usuwając 37 identycznych duplikatów z `backups/`.
- Poprzedni STATUS zawierał wyniki z wcześniejszego serwera. Zachowano go jako zapis historyczny, a bieżący status opisuje oddzielnie wyniki tej gałęzi.
- Obrazy bazowe i pakiety APK/DNF wymagają trwałej polityki wersjonowania, skanowania i odnawiania.

## Zakres weryfikacji

Bieżące wyniki testów i blokady znajdują się w `STATUS.md`. Test z podpisanymi tokenami i test z dostawcą zastępczym nie potwierdzają zgody szkoły, rzeczywistego manifestu Entra ani odbioru zewnętrznej poczty.

## Próba infrastruktury

W jednorazowej VM AlmaLinux 9.9 potwierdzono SELinux Enforcing, cgroups v2/systemd, podpisany Compose 2.40.3, politykę SELinux, broker danych, reguły nftables i siedem usług Compose. Pełny roundtrip v6 przeniósł na pusty cel trzy projekty, oba silniki baz, UUID, granty, pliki, stan Entra, sekret plikowy oraz dwa niezależne SFTP i odrzucił obcy klucz. Najnowszy test integracyjny przeszedł 25 scenariuszy, z pikiem 338 MiB dla transferu 20 MiB przy limicie backend 384 MiB; test sześciu równoległych Argon2-loginów również przetrwał bez OOM. Próby ujawniły i naprawiły konflikt podsieci, błędną nazwę volume, brak portu na bridge SFTP, rekursję fixture `fsfreeze`, pseudobazę `lost+found` w dumpie MariaDB i walidację markerów archiwów. Po zmianie dumpu/restoru MariaDB wymagany jest jeszcze świeży roundtrip; pozostają też testy reboot i osobny odbiór Rocky Linux.
