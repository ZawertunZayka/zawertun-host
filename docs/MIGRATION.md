# Migracja ZSTI Host między serwerami

Przećwicz tę procedurę na osobnej maszynie zgodnej z docelowym systemem operacyjnym. Dla AlmaLinux 9 lub Rocky Linux 9 obowiązuje SELinux w trybie Enforcing; dla Ubuntu Server użyj [instrukcji Ubuntu](UBUNTU.md). Na właściwą migrację zarezerwuj okno obejmujące wykonanie kopii, transfer i odtworzenie. Zachowaj istniejący serwer oraz jego dyski do zakończenia okresu obserwacji.

## Zakres kopii

Tryb migracyjny obejmuje dane aplikacji PostgreSQL, użytkowników, hasła lokalne, ustawienia, informacje o domenach, uprawnienia do projektów, stan Entra i TOTP, bazy MariaDB z uprawnieniami, obrazy ext4 projektów oraz archiwa. Obrazy zachowują UUID, rozmiar, właścicieli, tryby plików i zawartość. Kopia obejmuje zapisany port SFTP, klucz publiczny użytkownika i wolumeny kluczy serwera SSH. Zapisany stan Dockera wskazuje, które kontenery były uruchomione. Identyfikatory samych kontenerów i sieci Docker powstaną ponownie.

Weryfikacja odrzuca brakujące lub puste klucze hosta istniejącego SFTP. Dzięki temu odtworzenie zatrzymuje się przed niezamierzoną zmianą odcisku klucza serwera. Stan kontenera `created` dopuszcza brak wygenerowanej jeszcze pary hosta, ale nadal wymaga zachowanego klucza publicznego użytkownika.

Przed eksportem skrypt sprawdza rzeczywiste montowania każdego bieżącego kontenera SFTP. `/keys` musi wskazywać wolumen `zh-sshkeys-<UUID>`, a `/srv/files` obraz właściwego projektu. Starszy kod błędnie odczytywał `Volume.Name` z obiektu Dockerode i mógł zamontować wspólny wolumen `undefined`. Taki stan zatrzymuje kopię i wymaga naprawy przez operatora po zachowaniu oryginału. Nie kopiuj współdzielonego `authorized_keys` do wszystkich projektów. Uzgodnij właściwe klucze z właścicielami oraz zaplanuj odwołanie nieuprawnionego dostępu i bezpieczne ponowne utworzenie oddzielnych wolumenów.

Wycofany komunikator, czat i połączenia głosowe nie mają już interfejsu ani API. Istniejące historyczne tabele tych funkcji pozostają w bazie i przechodzą przez pełny zrzut PostgreSQL bez usuwania danych. System zgłoszeń do pomocy technicznej pozostaje aktywny i również jest objęty migracją.

Sekret aplikacji Microsoft zapisany bezpośrednio w chronionym `.env` przechodzi razem z tym plikiem. Przy konfiguracji plikowej użyj `MICROSOFT_CLIENT_SECRET_FILE=/run/zawertun-secrets/microsoft-client-secret` oraz pliku hosta `data/platform-secrets/microsoft-client-secret` z trybem 0600. Skrypt kopiuje go do chronionego archiwum `platform-secrets.tar.gz`, a odtwarzanie przywraca ten sam plik. Inna ścieżka w zmiennej `_FILE` zatrzymuje eksport do czasu przygotowania obsługiwanej konfiguracji. Istniejący inny sekret na celu wymaga decyzji operatora. Nie nadpisuje go odtwarzanie.

Migawka obejmuje również pasywne archiwum konfiguracji operatora `operator-config.tar.gz`, jeśli źródło ma odpowiednie pliki. Lista obejmuje `.env.cloudflared` w katalogu aplikacji, `/etc/zawertun/backup.env`, wskazany w nim plik `RESTIC_PASSWORD_FILE`, `/etc/cloudflared/config.yml` lub `config.yaml` oraz poświadczenia tunelu `/etc/cloudflared/<UUID>.json`. Pliki muszą być zwykłymi plikami bez dowiązań. Kopia obejmuje również plik wskazany przez `credentials-file` w tej konfiguracji, nawet jeśli znajduje się poza `/etc/cloudflared`. Poświadczenie o niestandardowej nazwie trafia do archiwum jako `cloudflared/credentials.json`. Token tunelu zapisany w aplikacyjnym `.env` przechodzi razem z tym plikiem.

Odtwarzanie zapisuje te materiały z trybem 0600 pod `backups/restored-settings`. Przed zaplanowanym przełączeniem operator przegląda konfigurację i instaluje potrzebne pliki we właściwych miejscach. Dla restic należy odtworzyć plik hasła w ścieżce wskazanej przez zachowany `backup.env`. Dla Cloudflare należy dopasować ścieżkę `credentials-file` do zatwierdzonego położenia poświadczenia na nowym serwerze oraz sprawdzić dostęp usługi pod SELinux. Konfiguracja pozostaje nieaktywna podczas próby. Kopię przenoś wyłącznie szyfrowanym, zaufanym kanałem. Jeśli poświadczenia transportu kopii korzystają z dodatkowych plików poza podaną listą, przenieś je oddzielnie.

Jeśli używasz dodatkowych baz PostgreSQL, przykładowo osobnej bazy Skarbnik, wykonaj i zweryfikuj ich kopie według odrębnej procedury. Efemeryczne sesje Net2FTP nie są migrowane, a webowy Net2FTP pozostaje niedostępny do osobnego odbioru bezpieczeństwa. Nowy Caddy wystawia nowy lokalny certyfikat dla panelu na porcie 8443.

PostgreSQL odtwarza dane aplikacji pod usługowym użytkownikiem `zawertun`. Backend ponownie nadaje standardowe uprawnienia usługowe. Jeśli instalacja ma własne role i ACL PostgreSQL, wyeksportuj je osobno i uzgodnij ich odtworzenie na etapie próby. Kopia MariaDB zawiera również tabele systemowe. Użyj na obu serwerach tego samego wydania MariaDB 11.4 i PostgreSQL 17 podczas przenosin. Aktualizację wersji baz przeprowadź jako oddzielną operację. [Dokumentacja PostgreSQL 17](https://www.postgresql.org/docs/17/backup-dump.html) · [Kopie MariaDB w kontenerach](https://mariadb.com/docs/server/server-management/automated-mariadb-deployment-and-administration/docker-and-mariadb/container-backup-and-restoration)

## Próba na osobnej maszynie

1. Przygotuj czysty system i sprawdź wymagania w [instrukcji RHEL 9](RHEL9.md) albo [instrukcji Ubuntu](UBUNTU.md). Zostaw wyłączony konektor Cloudflare na maszynie docelowej. Zapewnij wolne miejsce na pełną sumę logicznych rozmiarów obrazów, archiwa, bazy, warstwy Dockera i zapas 5 GiB dla platformy.
2. Umieść kopie sprawdzonych skryptów `backup.sh` oraz `migration-verify.py` w jednym prywatnym katalogu technicznym na źródle. Możesz wykonać kopię bez aktualizowania kodu uruchomionej aplikacji. Ustal okno przerwy, ponieważ skrypt zatrzyma usługi zapisujące dane. Upewnij się, że nie ma projektów w trakcie tworzenia lub usuwania i nie działają ręczne procesy zapisujące do obrazów albo baz.
3. Na źródle uruchom kopię próbną. Zastąp ścieżkę poniżej rzeczywistym położeniem przygotowanych skryptów. Kopia porównuje osobny spis UUID, rozmiarów i stanów projektów z obrazami oraz kontenerami. Projekty w stanie przejściowym, osierocone obrazy i niedokończony tryb `shared_php` wymagają naprawy przed eksportem.

   ```sh
   sudo /root/zawertun-migration-tools/backup.sh --migration
   ```

   Kopia trafia do `/opt/zawertun-host/backups/migration/<czas UTC>`. Powodzenie oznacza obecność `.complete`. Przy kopii próbnej skrypt przywraca poprzednio działające usługi. Obrazy są czytane podczas krótkotrwałego blokowania zapisów przez `fsfreeze`; nadal może być potrzebne odtworzenie dziennika przy pierwszym montowaniu, zgodnie z zachowaniem ext4. [Dokumentacja fsfreeze](https://www.man7.org/linux/man-pages/man8/fsfreeze.8.html)
4. Przenieś zweryfikowany katalog migawki szyfrowanym kanałem na maszynę docelową. Zachowaj właściciela root i tryb 0700 katalogu. Nigdy nie używaj migawki dostarczonej przez niezaufane źródło. Sumy wykrywają uszkodzenia podczas transferu i wymagają zaufanego kanału jako zabezpieczenia przed podmianą.
5. Przygotuj checkout docelowej wersji w `/opt/zawertun-host`. W poniższych poleceniach `$snapshot` oznacza ścieżkę do otrzymanego katalogu. Plik `.env` musi odpowiadać kopii. Utrata `ENCRYPTION_KEY` uniemożliwia odszyfrowanie haseł baz oraz kluczy TOTP.

   ```sh
   cd /opt/zawertun-host
   bash scripts/restore-migration.sh --verify "$snapshot"
   sudo install -m 600 -o root -g root "$snapshot/.env" .env
   # Wybierz polecenie zgodne z systemem docelowym:
   sudo bash scripts/install-rhel9.sh --prepare-only
   # albo, wyłącznie na Ubuntu Server po zakończeniu odbioru jego instalatora:
   sudo bash scripts/install-ubuntu.sh --prepare-only
   sudo bash scripts/restore-migration.sh --restore-empty-target "$snapshot"
   ```

   Po imporcie usuń profil `tunnel` z wartości `COMPOSE_PROFILES` w docelowym `.env` przed próbą uruchomienia. Zachowaj dokładną wersję pliku z migawki, żeby móc powtórzyć odtwarzanie. Następnie uruchom platformę na odizolowanym celu.

   ```sh
   sudo bash scripts/install-rhel9.sh --start
   ```

   Odtwarzanie wymaga pustego środowiska. Przed rozpakowaniem sprawdza miejsce na pełną sumę logicznych rozmiarów aktywnych i zarchiwizowanych obrazów oraz rezerwę 5 GiB. Osobno zapewnij miejsce dla importowanych baz i warstw Docker. W razie błędu zatrzymaj próbę. Zabezpiecz dzienniki w katalogu `data/.restore-*` i wróć do czystej migawki maszyny docelowej. Katalog może zawierać dane użytkowników i ma pozostać dostępny wyłącznie dla administratora.
6. Sprawdź logowanie lokalne w trybie migracji, awaryjne logowanie administratora z TOTP oraz wspólne projekty co najmniej dwóch kont. Porównaj liczbę rekordów i UUID projektów, rozmiary obrazów, działanie PHP i stron statycznych, uprawnienia baz, domeny oraz odciski kluczy SFTP. Przywracane uruchomienia przechodzą przez kontrolę zasobów runtime broker. Docelowy serwer musi pomieścić wcześniej uruchomione kontenery wraz z rezerwą pamięci dla platformy. Przy błędzie uruchamiania skrypt próbuje zatrzymać odtwarzane kontenery i kończy próbę błędem. Sprawdź ponowny rozruch i potwierdź, że startujące kontenery mają już zamontowane obrazy. Zweryfikuj również, że wyłączone projekty pozostają wyłączone oraz że porty publiczne i konfiguracja SELinux odpowiadają instrukcji.
7. Zweryfikuj Entra w osobnym środowisku testowym z adresem zwrotnym i poświadczeniem przypisanym do tego środowiska. Przed przełączeniem trybu sprawdź działanie konta administratora, szkolnych kont, blokowania gości i kont spoza uprawnionej grupy oraz powiązania istniejącego projektu. Wykonaj niezależną rejestrację testową w trybie e-mail tylko wtedy, gdy szkoła potwierdzi możliwość odbioru wiadomości z zewnątrz.

## Końcowy transfer i przełączenie

1. Zapisz aktualną konfigurację ingress Cloudflare i listę konektorów. Zatrzymaj ruch lub włącz tryb konserwacji w uzgodnionym oknie. Nie uruchamiaj niezależnych procesów zapisujących do źródłowych baz.
2. Wykonaj finalną kopię z flagą `--keep-source-stopped`. Polecenie pozostawia warstwę aplikacji, konsole baz i poprzednio działające kontenery projektów zatrzymane po pomyślnej weryfikacji. W razie błędu skrypt próbuje odmrozić obrazy i wznowić źródło.

   ```sh
   sudo /root/zawertun-migration-tools/backup.sh --migration --keep-source-stopped
   ```

3. Odtwórz finalną migawkę na czystej instancji docelowej przez tę samą procedurę. Przed przełączeniem sprawdź stan usług i odtworzone projekty bez publicznego ruchu. W czasie przekazania ruchu zatrzymaj konektor starego serwera, następnie włącz zatwierdzony konektor na nowym. Dwie aktywne instancje nie mogą równolegle przyjmować zapisów. Zmiany DNS i Cloudflare wykonuje wyłącznie upoważniony operator.
4. Dopiero po pozytywnej próbie samodzielnie włącz zatwierdzony tryb Entra w docelowej konfiguracji. Instalator i skrypt migracyjny zachowują tryb zapisany w przeniesionym `.env`.

## Rollback

**Przed wznowieniem zapisów na nowym serwerze** wyłącz jego konektor i aplikację. Na źródle, w poprzednim katalogu instalacji, uruchom z migawki wyłącznie wcześniej działające komponenty i kontenery projektów. Poniższe polecenia wykonaj w sesji administratora na źródle po sprawdzeniu położenia kopii i skryptu.

```bash
cd /opt/zawertun-host
mapfile -t services < <(awk 'NF' "$snapshot/active-services.txt")
if (("${#services[@]}")); then
  docker compose --profile '*' start "${services[@]}"
fi
mapfile -t projects < <(python3 /root/zawertun-migration-tools/migration-verify.py running "$snapshot")
if (("${#projects[@]}")); then
  docker start "${projects[@]}"
fi
```

Po przywróceniu lokalnej dostępności źródła włącz jego zatwierdzony konektor. Zweryfikuj jeden projekt PHP, jeden projekt statyczny, logowanie i bazy przed zdjęciem blokady zapisów.

**Po wznowieniu zapisów na nowym serwerze** zatrzymaj je ponownie i zabezpiecz pełną kopię jego aktualnego stanu. Stara kopia nie zawiera zmian powstałych po przełączeniu. Zaplanuj odtworzenie z nowego punktu w osobnym środowisku i dopiero potem ponownie skieruj ruch. Wersja kodu oraz baza z migracjami muszą być zgodne z nowym punktem.

## Zakres sprawdzenia

Lokalne testy automatyczne obejmują sumy kontrolne, spójność UUID i rozmiarów obrazów, odrzucanie stanów przejściowych, zachowanie trybów plików ext4 podczas rundy archiwizacji, odmowę niebezpiecznych celów Docker i dowiązań w archiwach kluczy oraz odtworzenie plikowego sekretu Microsoft. Sprawdzają także prywatne, nieaktywne odtworzenie konfiguracji operatora i poświadczeń restic. Uruchom je przez `python3 -m unittest discover -s tests -p test_migration.py`. Próba całej platformy na maszynie AlmaLinux lub Rocky wymaga osobnego środowiska z Dockerem, SELinux Enforcing i urządzeniami loop. Potwierdź jej wynik w `STATUS.md` przed przełączeniem ruchu.

Scenariusz `tests/migration-roundtrip.sh` wymaga oznaczonej pustej maszyny próbnej. Sprawdza przerwanie kopii po `fsfreeze`, odmowę zapisu kopii na zbyt małym osobnym systemie plików, wznowienie źródła, pełne odtworzenie danych oraz ponowny login obu kont. Po odtworzeniu łączy się przez SFTP z kontrolą oryginalnego klucza hosta i dotychczasowym kluczem klienta. Obecność scenariusza w repozytorium jest oddzielna od zapisanego wyniku jego wykonania.

### Kontrola odtworzonego PostgreSQL

W katalogu instalacji z działającą usługą postgres uruchom
`sudo bash scripts/restore-postgres-trial.sh`. Wymagany jest lokalny obraz
tej usługi i zaufana kopia dzienna. Skrypt bierze współdzieloną blokadę
kopii i sprawdza cały manifest. Prywatny kontener bez sieci importuje
zrzut do tmpfs (128 MiB), restartuje PostgreSQL i przekazuje spis projektów
do weryfikatora. Przy większej bazie użyj osobnego środowiska próbnego.
Nie przekierowuj surowego spisu do dziennika.

Kopia, próba oraz odtworzenie na pustym serwerze korzystają z jednego
zapytania. Po imporcie każdy UUID, stan, tryb wykonania i przydział
musi odpowiadać project-state.json. W trybie account wymagany jest
także zgodny właściciel. Starsze kopie w trybie project nie zawierają
właściciela w tym pliku. Rozbieżność zatrzymuje odtwarzanie przed importem
MariaDB i uruchomieniem środowisk. Zachowaj izolację celu, sprawdź źródło
kopii i zacznij ponownie na pustym celu. Nie poprawiaj ręcznie manifestu.

### Tożsamość serwera SFTP

Przy aktualizacji sprawdź obecność /usr/bin/ssh-keygen na obu maszynach.
Instalatory dodają openssh-client na Ubuntu oraz openssh-clients na RHEL.
Weryfikator korzysta z linuksowego memfd i /proc/self/fd do odczytu klucza
bez zapisywania dodatkowej kopii na dysku. Sprawdza zgodność zapisanej pary
Ed25519 także dla woluminów odłączonych od kontenera. Brak obu plików
jest dopuszczalny tylko dla woluminu bez zapisanego kontenera lub w stanie
created. Nie zastępuj uszkodzonej pary nową podczas migracji. Porównaj ją
z wcześniejszą zaufaną kopią. Zgodność pary nie potwierdza jeszcze logowania
przez SFTP ani zgodności odcisku z zapisem po stronie klienta.

### Próba odtworzenia MariaDB

Z katalogu repozytorium po pobraniu obrazu MariaDB wskazanego w Compose
uruchom `bash tests/mariadb-restore-trial.sh`. Test używa wyłącznie
tymczasowego systemu plików w kontenerze bez sieci i bez katalogów hosta.
Tworzy trzy bazy, eksportuje dwie i sprawdza ich zawartość po imporcie
do nowego katalogu danych oraz restarcie. Trzecia baza ma pozostać poza
kopią. Test sprawdza też funkcję, wyzwalacz, UTF-8 i dane binarne.
Ustawienie event_scheduler=OFF pozwala na eksport z --events bez
uruchamiania zdarzeń. DISABLED blokuje SHOW EVENTS w MariaDB 11.4.
Próba nie potwierdza odtworzenia kont, uprawnień ani haseł użytkowników.

Nowe i odtwarzane konta MariaDB mają wspólne ustawienia w
`apps/backend/src/mariaTenant.ts`. Każde konto ma pięć połączeń,
100000 zapytań na godzinę i domyślny limit czasu zapytania 10 s.
Nie jest to twarda kwota miejsca na dysku. Wdrożenie kodu nie zmienia
istniejących kont. Test odtworzenia zakłada konto z wygenerowanym
hasłem, sprawdza jego ustawienia sesji i odczyt własnej tabeli.
Próba odczytu tabeli drugiego konta musi zakończyć się błędem 1142.
