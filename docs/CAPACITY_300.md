# Odbiór szkolnej pojemności 200 statycznych + 100 PHP

## WordPress jako projekt PHP — pomiar lokalny 24 grudnia 2026

Wariant do pilotażu to jeden WordPress jako jeden z dwóch projektów ucznia.
Korzysta ze wspólnej puli 512 MiB właściciela, jednego miejsca PHP i osobnej
bazy MariaDB z ograniczonym użytkownikiem. Panel udostępnia [opcjonalną instalację](WORDPRESS.md)
z lokalnego obrazu. Limit 100 PHP obejmuje też pozostałe aplikacje PHP.
Przy 300 już rozmieszczonych stronach dodatkowe 300 instalacji wymagałoby
600 miejsc łącznie, w tym 400 PHP dla profilu 200 statycznych i 100 PHP.

Wersja 7.2 z [polskiego archiwum](https://pl.wordpress.org/download/) miała
4230 plików. SHA-256 badanego ZIP wynosił
`4443820b6a1d39c84b2c55bbaabfa91377ad8472a5c6e139956646156841a81f`.
Porównano dwa nowe obrazy plikowe 512 MiB w tmpfs, bez montowania.
Użyto mke2fs 1.47.4, opcji `-m 0 -E nodiscard -d` oraz odpowiednio pustego
katalogu i katalogu z rozpakowaną dystrybucją. Odczyt `dumpe2fs -h`
przy bloku 4096 bajtów dał 124687 i 86707 wolnych bloków oraz 32756
i 27946 wolnych inode. Różnica to 148,36 MiB oraz 4810 inode.
Pozostało 338,70 MiB przed dodaniem mediów, rozszerzeń, plików drugiej
strony i plików roboczych aktualizacji. 300 takich kopii zużyłoby około
43,46 GiB wewnątrz pul kont, bez baz danych.

W osobnej przestrzeni nazw bez sieci, PHP CLI 8.2.12 i MariaDB 10.4.32
przez lokalny socket, wykonano wp_install oraz pięć wywołań index.php
w osobnych procesach. Przy memory_limit 64M, wyłączonym cron, aktualizacjach
i ruchu zewnętrznym szczyt memory_get_peak_usage(true) wyniósł 42,5 MiB
podczas instalacji i 40 MiB przy każdej stronie. Każda odpowiedź zawierała
tytuł witryny. Nowa baza miała 12 tabel. To pomiar alokacji PHP, nie RSS
kontenera. Nie sprawdza działania HTTP, TLS, PHP-FPM, edytora ani obciążenia HDD.

[Test obrazu na jednorazowym runnerze GitHub](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51601047166/job/159489610061)
dla 0c818cd potwierdził instalację z lokalnej kopii przez RuntimeBroker,
odpowiedź HTTP PHP-FPM 8.3 i nginx, ochronę konfiguracji, odmowę ponownej
instalacji i logowanie po restarcie z MariaDB 11.4. Obowiązywał limit
128 MiB i 0,25 CPU dla jednego projektu. Nie mierzono przepustowości
szkolnego HDD ani wydajności całej klasy.

[Drugi test na 9a64fa1](https://github.com/ZawertunZayka/zawertun-host/actions/runs/51601462978/job/159491011422)
sprawdził dodatkowo ciasteczko Secure i HttpOnly, zapis szkicu przez API
WordPress podczas odczytu strony głównej i odmowę odczytu szkicu bez sesji.

## Restart usług w KVM

[Odtworzenie dwóch baz i jednego PHP-FPM](test-results/reboot-services-2026-12-19.md)
przeszło z 300 pulami na dysku wirtualnym. Próba obciążenia całej klasy pozostaje otwarta.

## Restart magazynu w KVM

[Próba 300 pul ext4](test-results/reboot-vm-2026-12-19.md) obejmuje działający broker Python i Docker na Ubuntu 26.04. Odbiór eksperymentalnego runtime Rust, PHP i fizycznego HDD pozostaje osobnym zadaniem.

## Profil mieszany — 16 grudnia 2026

Domyślny budżet 160 GiB obejmuje 300 kont po 512 MiB (150 GiB łącznie).
Pozostałe 10 GiB w tym budżecie nie stanowi rezerwy na kopie zapasowe.
Przed testem sprawdź rzeczywiste ustawienia instalacji i wolne miejsce.
30 środowisk po 128 MiB oznacza 3,75 GiB limitów RAM. Suma limitów CPU
wynosi 7,5 rdzenia. Przy czterech rdzeniach dopuszczenie 30 środowisk
zależy od obciążenia i rezerwy dla infrastruktury.

Wyłącznie na jednorazowej VM z 4 CPU i 13 GiB RAM spełniającej warunki
poniższego testu, uruchom profil mieszany poleceniem

```sh
sudo env ZAWERTUN_DISPOSABLE_STACK=true ZAWERTUN_LOAD_PROFILE=mixed \
  ZAWERTUN_LOAD_STORAGE=account ZAWERTUN_LOAD_ACTIVE_PHP=30 ZAWERTUN_SOAK_MINUTES=60 \
  ZAWERTUN_SOAK_CLIENTS=30 ZAWERTUN_SOAK_MAX_RPS=30 node tests/php-300-load.mjs
```

Skrypt tworzy 300 kont z sesjami testowymi w trybie legacy i 300 projektów
przez API. Dla 200 stron statycznych i 30 aktywnych
PHP sprawdza treść właściwą dla każdej domeny przy 10, 30, 50, 100 i 300
klientach. Pozostałe 70 PHP zatrzymuje ręcznie. Profil nie sprawdza logowania
Entra, dwóch witryn tego samego właściciela ani automatycznego wybudzania. Nie zwiększaj
limitów, żeby wymusić ukończenie testu. Odmowa przyjęcia projektu to wynik.

Użyj pustej maszyny testowej z plikiem /etc/zsti-disposable-test opisanym
poniżej, zamkniętą rejestracją i AUTH_MODE=legacy. Nie podłączaj domeny
publicznej ani tunelu. Ustaw ZAWERTUN_LOAD_STORAGE=account wyłącznie dla
profilu mixed. Ten parametr nie zmienia konfiguracji serwera. Wymaga
STORAGE_MODE=account, MAX_PROJECTS=2 i USER_STORAGE_MB=512 w backendzie
i brokerze, PLATFORM_STORAGE_MB=163840 w brokerze oraz obsługi quota-status.
Brak parametru zachowuje wcześniejszy wariant STORAGE_MODE=project.

Próba account wymaga pustej bazy użytkowników, wolnych pul i braku archiwów.
Przed dodaniem kont skrypt odrzuca gościa z ponad 4 procesorami logicznymi
lub ponad 13 GiB pamięci. Sprawdza też wolne miejsce zgłoszone przez brokera.
Dla 300 właścicieli i rezerwy 5 GiB potrzeba co najmniej 305 GiB wolnego
miejsca podczas przygotowania testu. To konserwatywne wymaganie scenariusza
usuwania wszystkich witryn z zachowaniem archiwów. Budżet aktywnych pul
pozostaje równy 160 GiB. Zostaw dodatkowe miejsce na logi i zmiany w bazach.

W results.json sprawdź machine, backendImage i diskBudget. Skrypt zapisuje
model i liczbę CPU, RAM widoczną w systemie gościa, wersję jądra i Node,
typ systemu plików, skróty skryptów, dostępny identyfikator Git narzędzi
oraz identyfikator obrazu backendu. Brak danych z Git lub findmnt daje null.
System plików gościa nie identyfikuje fizycznego nośnika. Do wyników dołącz
opis dysku hosta, limitów I/O i wersji wdrożenia.
Pola storageBefore, storageLoaded i storageAfter w results.json podają liczbę
aktywnych pul, limity, rezerwacje i logiczny rozmiar archiwów. Przed ruchem
HTTP skrypt wymaga dokładnie 300 pul, 150 GiB rezerwacji i zgodności skrótu
mapowania wszystkich projektów na właścicieli, także dla zatrzymanych PHP.
Po usunięciu projektów przez API skrypt sprawdza właścicieli w SQL,
zwalnia puste pule przez broker i sprawdza brak aktywnych rezerwacji.
Prywatne archiwa pozostają w maszynie testowej. Zapewnij miejsce na obrazy
i archiwa jednocześnie, do 300 GiB łącznie plus rezerwa systemu. Po zebraniu
wyników wycofaj całą jednorazową VM. Wariant account ma testy jednostkowe,
próba 300 rzeczywistych witryn na VM pozostaje do wykonania.

Opcjonalny test ciągły trwa od 1 do 480 minut po udanych falach.
Domyślnie trwa 0 minut. Obsługiwane liczby klientów odpowiadają falom.
Co minutę zapisuje liczniki CPU i dysku z /proc, PSI, dostępną pamięć i licznik
OOM całej VM. Zmiana licznika OOM przerywa test. Percentyle fazy ciągłej
obejmują błędy i są zaokrąglane w górę do 1 ms. Powyżej 60 s histogram
zwraca null dla percentyla poza skalą i osobną liczbę przekroczeń.
Pole `soak.byRuntime` rozdziela statystyki PHP i plików statycznych.
RPS każdej grupy odnosi się do czasu całej fazy. Trzy histogramy zajmują
łącznie około 1,4 MiB niezależnie od długości próby. Pole `bodyMismatches`
liczy odpowiedzi HTTP 200 z błędną treścią. Do zaliczenia testu wymagana
jest co najmniej jedna pełna runda po aktywnych witrynach bez błędów.
Raporty komponentów nie potwierdzają wydajności i5 ani HDD.

### Odczyt wyników I/O i ciągłości pracy

W polach `provisionResources.diskIO`, `waves[].resources.diskIO` i
`soak.resources.diskIO` porównaj odczyty i zapisy w bajtach, liczbę operacji
oraz czas zajętości urządzenia w ms. Są to przyrosty liczników całej VM.
Nie sumuj partycji, dysku i urządzeń mapowanych. Mogą reprezentować te same
dane. Zmiana urządzenia lub cofnięcie licznika daje wynik niedostępny.
Ustal, które urządzenie obsługuje katalog danych, np. poleceniem
`findmnt -no MAJ:MIN,SOURCE --target /opt/zawertun-host/data`.

Po utworzeniu projektów test zapamiętuje identyfikatory pracujących
kontenerów. Po każdej fali i po teście ciągłym pole `containers` pokazuje
zmiany względem tego samego stanu początkowego. Nie sumuj kolejnych fal.
`restarted` liczy kontenery ze zmienionym czasem uruchomienia lub licznikiem
restartów. `restarts` sumuje tylko dodatnie przyrosty liczników. Zmiana
procesu, utrata kontenera, zatrzymanie lub sygnał OOM wyklucza zaliczenie
próby. Nie są śledzone krótkotrwałe kontenery powstałe między próbkami.

### Kontrolowany ruch klasy i próba przeciążenia

W izolowanej VM można ustawić wspólny limit żądań rozpoczynanych na sekundę
podczas próby ciągłej. Poniżej 30 klientów może mieć łącznie do 30 żądań
w toku. Generator rozpoczyna najwyżej 30 żądań na sekundę w całej grupie.

```sh
sudo env ZAWERTUN_DISPOSABLE_STACK=true ZAWERTUN_LOAD_PROFILE=mixed \
  ZAWERTUN_LOAD_STORAGE=account ZAWERTUN_LOAD_ACTIVE_PHP=30 ZAWERTUN_SOAK_MINUTES=60 \
  ZAWERTUN_SOAK_CLIENTS=30 ZAWERTUN_SOAK_MAX_RPS=30 node tests/php-300-load.mjs
```

Dopuszczalne wartości ZAWERTUN_SOAK_MAX_RPS to liczby całkowite od 1 do 1000.
Pominięcie parametru lub ustawienie 0 zachowuje próbę ciągłą bez ograniczania
tempa. W obu trybach krótkie fale wstępne zachowują pełną współbieżność.
Generator pomija zaległe terminy, gdy odpowiedzi lub odczyt liczników się
opóźniają. Sprawdź uzyskane `soak.rps` obok ustawionego `soak.maxRps`.
Opóźnienie żądania liczymy od wysłania, bez czasu oczekiwania na termin.

Ruch lokalny korzysta z jednego adresu IP. Limit trasy statycznej wynosi
6000 żądań na minutę. Licznik `http429` obejmuje odrzucone żądania w falach,
próbie ciągłej i raportach poszczególnych typów witryn. Są one nadal błędami
ujętymi w `otherErrors` i w percentylach. Nie sumuj tych pól. Wynik przy
ograniczonym tempie nie potwierdza przepustowości przy przeciążeniu.

Przy tworzeniu kont testowych transakcja zakłada blokadę rejestracji,
uwzględnia już zajęte miejsca w MAX_USERS i stosuje MAX_PROJECTS z konfiguracji.
Dla 300 kont przy limicie 300 wymagana jest pusta baza użytkowników na VM.
Przekroczenie pojemności zatrzymuje przygotowanie przed pierwszym zapisem.

## Historyczny scenariusz 300 jednoczesnych PHP — 2 grudnia 2026

Poniższy eksperyment dokumentuje wcześniejszy, zastąpiony cel i pozostaje celowo niewykonany. Nie jest obecnym profilem ani domyślną konfiguracją. Samo działanie kontenerów nie określa liczby jednoczesnych żądań ani czasu odpowiedzi.

Zmiany w kodzie pozwalają ustawić `MAX_RUNNING` maksymalnie na 300, ale ówczesna wartość domyślna wynosiła60 (nowa wynosi30). Broker sprawdza pamięć każdego działającego kontenera i odmawia uruchomienia, gdy suma limitów narusza `HOST_MEMORY_RESERVE_MB`. Nie zmniejszać limitów pamięci kontenerów ani rezerwy hosta wyłącznie po to, aby przejść kontrolę: ustawienia PHP, rzeczywiste aplikacje i jednoczesne obciążenie muszą się w nich mieścić.

Przy obecnym limicie 128 MiB na projekt, 300 projektów wymaga 37,5 GiB samych limitów kontenerów. Obecny host ma około 13 GiB RAM. Mniejszy limit procesu PHP może wywołać OOM lub błędy aplikacji, więc nie jest automatycznym rozwiązaniem. Cztery CPU są współdzielone przez wszystkie projekty i platformę.

Ówczesny problem dysku: 300 ×1200MiB to 351,6 GiB aktywnych alokacji, podczas gdy globalny limit obrazów to 120 GiB. Bazy, archiwa i kopie zapasowe zajmują dodatkowe miejsce; MariaDB ma osobny współdzielony obraz i nie zapewnia indywidualnej twardej kwoty. Pełne gwarancje przestrzeni wymagają odpowiedniej pojemności, kwot baz i przetestowanego odtwarzania kopii.

Odbiór należy wykonać na odizolowanej maszynie o porównywalnych zasobach, bez danych produkcyjnych. Wykonać 300 projektów PHP, zmierzyć pamięć i CPU przy bezczynności oraz podczas uzgodnionego ruchu, osobno przetestować żądania z bazą, przesyłanie plików, panel administracyjny, reboot, izolację i reakcję na brak zasobów. Zebrać błędy HTTP, opóźnienia p50/p95/p99, OOM, restarty kontenerów, użycie CPU/RAM/dysku i zachowanie zdrowia platformy. Weryfikacja rzeczywistego logowania Entra wymaga osobnej próby z kontem szkolnym; test syntetyczny nie powinien masowo obciążać Microsoft ani Cloudflare.

Obecne testy jednostkowe sprawdzają zachowanie limitów i ograniczanie równoległości dla 300 syntetycznych pozycji. Nie potwierdzają osiągów 300 kontenerów, wydajności 4 CPU, rzeczywistego opóźnienia stron ani bezpieczeństwa przy obciążeniu.

## Wstępny test na jednorazowej VM

`tests/php-300-load.mjs` wymaga roota, zmiennej `ZAWERTUN_DISPOSABLE_STACK=true` i zwykłego pliku `/etc/zsti-disposable-test` należącego do roota. Wykonuje żądania wyłącznie do lokalnego stosu `https://localhost:8443` i `http://127.0.0.1`; wymaga `AUTH_MODE=legacy`, zamkniętej rejestracji, domeny testowej `zawertun.com`, zdrowego stosu oraz osobnej bazy i danych. Ten historyczny skrypt przekroczy nowe MAX_PHP_PROJECTS100; wymaga odrębnej, jawnie eksperymentalnej konfiguracji na maszynie o odpowiednich zasobach i nie może służyć odbiorowi200+100 bez adaptacji. Przy pięciu projektach i 1200 MiB na konto pierwszy projekt zajmuje 240 MiB; same obrazy 300 projektów potrzebują około 70 GiB plus rezerwa dysku.

```sh
sudo env ZAWERTUN_DISPOSABLE_STACK=true node tests/php-300-load.mjs
```

Skrypt tworzy 300 syntetycznych użytkowników i sesji bez rejestracji Entra, zakłada projekty przez API, a następnie wysyła po jednym jednoczesnym lokalnym żądaniu do każdego projektu. Zapisuje wyniki, czasy i próbki zasobów w `/var/lib/zawertun-test-evidence/php-300-*/results.json`. Wykrywa odmowę limitu lub błąd HTTP jako niepowodzenie; usuwa wyłącznie dane swoich fixture, a gdy nie może bezpiecznie ustalić ich stanu, zapisuje identyfikatory do ręcznego przeglądu. Dla ochrony danych uruchamiaj go tylko na przeznaczonej do zniszczenia VM.

Ten scenariusz bada pojedynczą falę prostych odpowiedzi PHP. Nie obejmuje długotrwałego ruchu, realnych aplikacji, baz danych, Cloudflare ani prawdziwego Microsoft Entra. Nawet sukces nie stanowi pełnego odbioru 300 stron opisanych powyżej. Scenariusz nie został jeszcze uruchomiony na VM.

### Pomiar poszczególnych fal

Pola `waves[].resources` i `soak.resources` zawierają migawki całej VM
przed i po ruchu HTTP. Obejmują również generator ruchu i narzut pomiarów.
Nie obejmują tworzenia kont ani oczekiwania na zakończenie docker stats.
Wartość `cpuBusyPercent` pomija idle, iowait i steal. Czas guest jest już
wliczony w user i nice. Przy zbyt krótkim pomiarze lub cofnięciu licznika
oba procenty przyjmują null. Pole `oomKills` podaje przyrost w danej fazie.
Wzrost względem początku próby przerywa kolejne fale. Porównując diskstats
wybierz urządzenie z danymi i nie doliczaj ponownie jego partycji.
Test parsera i generatora: `node --test tests/site-load-wave.test.mjs`.

### PostgreSQL — 300 kont i 300 rezerwacji

W zadaniu CI postgres-integration (projectCapacity) test
`apps/backend/test/hostingCapacity.postgres.mjs` uruchamia migracje na
pustym schemacie public w jednorazowej bazie PostgreSQL. Tworzy 300 kont
i sesji testowych, odrzuca konto 301 i rezerwuje 200 miejsc statycznych
oraz 100 PHP przez funkcję reserveProject. Sprawdza zajętość po zatrzymaniu
PHP i po wyścigu 50 żądań o dwa zwolnione miejsca. Po teście usuń razem
zestaw testowy i jego jednorazowy klaster. Nie używaj bazy użytkowników.

16 grudnia 2026, i5-12450H, tmpfs, PostgreSQL 17.12 bez TCP,
limity cgroups 3 CPU / 1 GiB na PostgreSQL i 1 CPU / 1 GiB na Node:
130 ms na utworzenie i kontrolę kont oraz 341 ms na 300 rezerwacji.
Po restarcie klastra odczytano 300 kont, 300 sesji oraz 200 + 100 projektów.
To pomiar transakcji przydziału miejsc. Nie uruchamia kontenerów, nie
tworzy obrazów dyskowych i nie mierzy ruchu HTTP ani logowania Entra.

Powtórka z kontrolą izolacji używa Fastify inject z lokalnymi sesjami.
Każdy z 300 użytkowników odczytał własny profil i jedną sesję. Sprawdzono
uprawnienia do własnego projektu, odmowę dostępu do plików sąsiada
oraz odmowę usunięcia cudzej sesji. Po sprawdzeniu nadal istniało
300 sesji. Nie testowano połączeń z Microsoft ani rzeczywistych operacji
na plikach. W tym przebiegu zapis i kontrola kont zajęły 95 ms,
rezerwacje 409 ms, cały przypadek testowy 2299 ms.

### Powtórzenie testu PostgreSQL — 16 grudnia 2026

Próba 9c82842 ujawniła odrzucenie drugiej partii 150 kont przez nowy
warunek pustej bazy. Po poprawce test rozpoznaje wyłącznie losowe UUID
ze swojego uruchomienia. Pełny test VM nadal wymaga pustej bazy na starcie.
Lokalna powtórka na PostgreSQL 17 z gniazdem Unix i tmpfs, z dwoma CPU
dla bazy i dwoma dla Node, przyjęła obie partie i odrzuciła konto 301.
Rezerwacje objęły 200 stron statycznych i 100 PHP. Przy dwóch wolnych miejscach
odrzucono 48 z 50 równoczesnych wniosków. Efektywny limit wyniósł 512 MiB
również przy pozostałym starym wpisie PROJECT_STORAGE_MB=1200.
Test dotyczy rezerwacji SQL i dostępu API. Nie mierzy pracy kontenerów.
