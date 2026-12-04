# Aktualizacje ZSTI Host i bezpieczny powrót

Procedura zakłada osobną maszynę docelową AlmaLinux 9, Rocky Linux 9 albo Ubuntu Server zgodnie z poziomem wsparcia wskazanym w [STATUS.md](../STATUS.md). Instalator Ubuntu nadal wymaga pełnej próby w osobnej VM i nie jest dopuszczony do produkcji. Istniejąca instalacja oraz jej dyski pozostają dostępne do powrotu. Aktualizacja bazy odbywa się na kopii odtworzonej na pustym celu. Platforma nie ma sprawdzonego automatycznego cofania migracji SQL. Samo uruchomienie starszego obrazu backendu na zmienionej bazie nie jest procedurą rollback.

Polecenia poniżej wykonuje upoważniony administrator w uzgodnionym oknie. Nie uruchamiają się przez CI. Przełączenie Cloudflare, zatrzymanie ruchu oraz zmiany usług produkcyjnego serwera wymagają osobnej zgody operatora. Zachowaj SELinux Enforcing. Nie uruchamiaj `docker compose down --volumes` na źródle.

## Pakiet źródłowy bez Git na celu

`scripts/release-package.py` tworzy code-only archiwum ze wskazanego commitu przez Git objects. Nie kopiuje working tree, .env, danych, backupów, zależności ani historycznych versions. Nie instaluje i nie wypakowuje plików na serwerze.

```sh
python3 scripts/release-package.py create --repo /path/to/checkout --ref FULL_COMMIT --output /trusted/export/source.tar.gz
python3 scripts/release-package.py verify /trusted/export/source.tar.gz --expected-commit FULL_COMMIT --expected-sha256 TRUSTED_ARCHIVE_SHA256
```

Output musi być nowym plikiem w istniejącym rzeczywistym katalogu. Zachowaj pełny commit i archive_sha256 z wyniku oraz wyniki CI. Wbudowany commit/hashes nie dowodzą autentyczności nieznanego archiwum: expected-sha256 musi pochodzić z zaufanego kanału. Weryfikacja nie zezwala na nadpisanie istniejącej instalacji, bazy lub sekretów.

Na non-Git instalacji najpierw zabezpiecz prywatny snapshot działającego kodu, konfiguracji i dokładnych image IDs. Kopia danych z backup.sh nie zawiera całego kodu/obrazów. Nowy pakiet nie dowodzi wersji starej instalacji i sam nie jest gotowym updaterem ani procedurą rollback. Dotychczasowy instalator clean-host nadal nie może służyć do aktualizacji serwera z danymi.

## Wybór wersji i przygotowanie kopii

1. Wybierz pełny, sprawdzony identyfikator commitu z gałęzi `production-ready`. Zapisz wyniki CI, próbnej instalacji, odtworzenia oraz restartu maszyny. Wszystkie wymagane kontrole mają dotyczyć tej samej wersji. Przeczytaj `CHANGELOG.md`, `STATUS.md`, instrukcję dla [RHEL 9](RHEL9.md), [Ubuntu](UBUNTU.md) i [ograniczenia migracji](MIGRATION.md). Nierozwiązane blokery wydania wymagają decyzji przed produkcyjnym przełączeniem.
2. Na źródle zachowaj prywatną kopię kodu. Poniższe polecenia wymagają czystego drzewa Git, również bez nowych nieignorowanych plików. Przy lokalnych zmianach przerwij i zabezpiecz je osobno, bez automatycznego resetowania lub usuwania.

   ```bash
   sudo -i
   set -euo pipefail
   cd /opt/zawertun-host
   test -z "$(git status --porcelain)"
   umask 077
   stamp=$(date -u +%Y%m%dT%H%M%SZ)
   release_backup="/root/zsti-release-$stamp"
   install -d -m 700 "$release_backup"
   git rev-parse HEAD > "$release_backup/source-commit"
   git bundle create "$release_backup/source.bundle" --all
   git bundle verify "$release_backup/source.bundle"
   docker compose --profile '*' config --images > "$release_backup/source-image-references"
   mapfile -t image_ids < <(docker compose --profile '*' images --quiet | sort -u)
   test "${#image_ids[@]}" -gt 0
   docker image inspect "${image_ids[@]}" > "$release_backup/source-images.json"
   ```

   Dodatkowo zachowaj obrazy faktycznie używane przez projekty i platformę, jeśli nie można ich ponownie pobrać. Po sprawdzeniu miejsca można wykonać `docker image save --output "$release_backup/source-images.tar" "${image_ids[@]}"`. Lista Compose nie obejmuje dynamicznych obrazów projektów `zawertun/*`. Zapisz potrzebne lokalne obrazy projektów osobno. Archiwum pozostaje materiałem prywatnym. Nie usuwaj działających obrazów źródła podczas okresu obserwacji.
3. Przygotuj narzędzia `backup.sh`, `migration-verify.py` i `restore-migration.sh` z wybranego, sprawdzonego commitu w prywatnym katalogu technicznym. Kopię źródła można wykonać bez podmiany jego uruchomionego backendu. Najpierw wykonaj i odtwórz kopię próbną według [instrukcji migracji](MIGRATION.md). Przenoś dane szyfrowanym kanałem i zachowaj tryby 0700 katalogu oraz 0600 sekretów.

Obrazy bazowe i usług w nowej wersji wskazują konkretne digesty. Budowanie lokalnych obrazów nadal korzysta z repozytoriów pakietów, więc sam commit nie gwarantuje identycznego wyniku kolejnego budowania. Zachowaj identyfikatory oraz archiwa przetestowanych obrazów. Aktualizację wersji PostgreSQL albo MariaDB wykonuj jako osobną, przećwiczoną operację.

## Próba nowej wersji

Na osobnej, czystej maszynie pobierz repozytorium i wybierz dokładny commit. Zmienna `reviewed_commit` musi zawierać zatwierdzony 40-znakowy identyfikator. Nie wstawiaj do niej ruchomej nazwy gałęzi.

```bash
sudo -i
set -euo pipefail
umask 077
read -r -p 'Zatwierdzony pełny identyfikator commitu: ' reviewed_commit
[[ $reviewed_commit =~ ^[0-9a-f]{40}$ ]]
git clone --no-checkout https://github.com/ZawertunZayka/zawertun-host /opt/zawertun-host
cd /opt/zawertun-host
git checkout --detach "$reviewed_commit"
test "$(git rev-parse HEAD)" = "$reviewed_commit"
```

Wybierz zaufaną migawkę i wykonaj opisane w `MIGRATION.md` sprawdzenie, instalację chronionego `.env`, przygotowanie systemu oraz `--restore-empty-target`. Zachowaj `ENCRYPTION_KEY`, identyfikatory projektów i poświadczenia. Nie generuj nowego `.env` w miejsce kopii istniejącej instalacji.

Na celu pozostaw wyłączone konektory Cloudflare, plik `.env.cloudflared` i profil Compose `tunnel`. Odtwarzanie umieszcza konfigurację operatora nieaktywnie w `backups/restored-settings`. Jeśli przeniesiony `.env` ustawia `COMPOSE_PROFILES`, po odtworzeniu i zachowaniu jego oryginalnej kopii usuń z tej wartości profil `tunnel` przed uruchomieniem próby. Instalator `--start` może włączyć przygotowany systemowy konektor, gdy istnieją jego usługa oraz plik tokenu.

Uruchom platformę na odizolowanym celu i sprawdź stan.

```bash
cd /opt/zawertun-host
bash scripts/install-rhel9.sh --start
bash scripts/install-rhel9.sh --check
curl --insecure --fail --silent --show-error https://localhost:8443/api/health
```

Sprawdź konta, awaryjne logowanie administratora z TOTP, pliki, uprawnienia współpracowników, PHP, hosting statyczny, SFTP i bazy. Porównaj UUID, domeny, klucze SSH oraz rozmiary obrazów. Po restarcie sprawdź montowania przed startem kontenerów i stan wyłączonych projektów. Test `tests/migration-roundtrip.sh` służy wyłącznie pustej, oznaczonej maszynie z danymi syntetycznymi. Nie uruchamiaj go na kopii rzeczywistych danych.

Zmianę `AUTH_MODE` na Microsoft albo szkolny e-mail przeprowadź oddzielnie po pozytywnych testach wymaganych w [instrukcji Entra](MICROSOFT_ENTRA.md). Nie aktywuj przesłanego wcześniej ujawnionego sekretu aplikacji. W próbie użyj nowego poświadczenia i adresu zwrotnego zatwierdzonego dla środowiska testowego.

## Ostateczne przełączenie

1. Uzgodnij okno przerwy i zablokuj nowe zapisy na źródle. Zatrzymaj lub odłącz publiczny konektor w zatwierdzony sposób. Zatrzymaj ręczne procesy zapisujące do baz i plików. Zabezpiecz źródło przed przypadkowym ponownym uruchomieniem aplikacji lub konektora podczas przekazania.
2. Wykonaj finalną kopię narzędziem z prywatnego katalogu.

   ```bash
   /root/zawertun-migration-tools/backup.sh --migration --keep-source-stopped
   ```

   Sukces oznacza zweryfikowaną migawkę ze znacznikiem `.complete`. Skrypt pozostawia poprzednio działające warstwy aplikacji i projekty zatrzymane. Błąd powoduje próbę odmrożenia systemów plików i wznowienia źródła. Sprawdź rzeczywisty wynik polecenia oraz stan usług.
3. Przenieś finalną migawkę szyfrowanym kanałem. Odtwórz ją na pustym celu z dokładnie tą samą wersją, która przeszła próbę. Nie importuj finalnej migawki na próbnie uruchomioną bazę. Przed przełączeniem zatwierdź zgodność danych i zdrowie usług.
4. Zapisz czas przełączenia i punkt kopii. Uaktywnij zatwierdzony konektor docelowy dopiero po zatrzymaniu źródłowego. Tylko jedna instalacja może przyjmować produkcyjne zapisy. Sprawdź panel i co najmniej jeden istniejący projekt przez publiczną domenę. Nie zmieniaj DNS, jeśli uzgodniona konfiguracja Tunnel tego nie wymaga.
5. Monitoruj błędy API, zajętość dysku, pamięć, zdarzenia SELinux, stan kopii oraz dostępność projektów. Wykonaj nową kopię działającego celu i próbę odczytu repozytorium zewnętrznego. Zachowaj stare dyski i obrazy do zakończenia uzgodnionego okresu obserwacji.

## Rollback

Przed dopuszczeniem produkcyjnych zapisów na celu wyłącz jego konektor i warstwę aplikacji oraz zatrzymaj odtworzone kontenery projektów. Przywróć wcześniej działające komponenty źródła na podstawie `active-services.txt` i `runtime-state.txt` finalnej migawki, zgodnie z poleceniami w [instrukcji migracji](MIGRATION.md#rollback). Dopiero po sprawdzeniu źródła uaktywnij jego konektor. Danych próbnych celu nie scalaj ze źródłem.

Po dopuszczeniu produkcyjnych zapisów na celu zatrzymaj nowe zapisy i wykonaj pełną, zweryfikowaną kopię jego aktualnego stanu. Zabezpiecz ją również poza serwerem. Sam powrót do starych dysków utraciłby zmiany powstałe po przełączeniu. Odtwórz nowy punkt na osobnym pustym środowisku z wersją kodu zgodną z jego schematem. Powrót do starego schematu wymaga osobnego, sprawdzonego planu przeniesienia nowych danych. Przy braku takiej ścieżki utrzymuj przerwę konserwacyjną i napraw nową wersję na zachowanej kopii.

Procedura nie wykonuje automatycznego downgrade bazy ani przełączania Cloudflare. Decyzję podejmuje operator na podstawie zachowanych danych, wyników kontroli i czasu wznowienia zapisów.
