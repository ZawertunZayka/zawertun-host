# Kopie zapasowe i odtwarzanie

Timer `zawertun-backup.timer` uruchamia kopię codziennie o 03:00 UTC i nadrabia zadanie po przestoju. Domyślne miejsce to `/opt/zawertun-host/backups/daily/<czas UTC>`, a domyślna retencja wynosi siedem dni. Retencja dotyczy wyłącznie zakończonych kopii automatycznych. Zmień katalog lub retencję przez `ZAWERTUN_BACKUP_DIR` i `ZAWERTUN_BACKUP_DAYS`.

Kopia codzienna zawiera zrzuty PostgreSQL i MariaDB, pełne obrazy ext4 aktywnych projektów, stan kontenerów i usług, istniejące archiwa, wolumeny kluczy SFTP, konfigurację Compose i chroniony `.env`. Obejmuje również plikowy sekret Microsoft z katalogu `data/platform-secrets` oraz pasywną konfigurację operatora opisaną w instrukcji migracji. W archiwum operatora mieszczą się ustawienia restic wraz ze wskazanym plikiem hasła, plik tokenu systemowego Cloudflare i standardowe pliki jego konfiguracji oraz poświadczeń. Odtwarzanie zachowuje je w prywatnym katalogu do przeglądu operatora. Przez czas wykonywania kopii platforma zatrzymuje backend, czynne konsole baz i uruchomione kontenery projektów. `flock` blokuje równoległą kopię lub odtwarzanie. Znacznik `.complete` jest zapisywany po sprawdzeniu kompresji oraz sum SHA-256. Brak montowania aktywnego obrazu przerywa kopię.

Zrzuty i duże archiwa są zapisywane strumieniowo z kontrolą wolnego miejsca na każdym bloku 1 MiB. Kopia zatrzymuje się przed naruszeniem rezerwy 5 GiB systemu plików docelowego, usuwa niekompletny katalog i próbuje odmrozić oraz wznowić źródło. Zapewnij osobną pojemność na retencję kopii i monitoruj inne procesy zapisujące na ten sam dysk.

```sh
sudo /opt/zawertun-host/scripts/backup.sh
systemctl list-timers zawertun-backup.timer
sudo systemctl status zawertun-backup.service
sudo journalctl -u zawertun-backup.service
```

Zaufaną migawkę sprawdź poleceniem `sha256sum -c SHA256SUMS` z jej katalogu. Pliki zawierają dane osobowe, konfigurację poświadczeń i prywatne klucze serwera. Dostęp do kopii oraz do plików konfiguracji ogranicz do administratorów systemu.

Pełny zrzut PostgreSQL zachowuje także istniejące historyczne tabele wycofanego komunikatora i połączeń głosowych. Odtworzenie danych nie przywraca usuniętego API ani interfejsu tych funkcji. Zgłoszenia do pomocy technicznej nadal działają i są objęte kopią.

## Szyfrowana kopia poza serwerem

Zainstaluj restic na serwerze, przygotuj repozytorium i utwórz `/etc/zawertun/backup.env` z właścicielem root i trybem 0600. Ustaw `RESTIC_REPOSITORY` oraz `RESTIC_PASSWORD_FILE` wskazujący osobny chroniony plik. Jeśli repozytorium wymaga własnych poświadczeń transportu, przekaż je z tego samego chronionego środowiska. Backup zapisuje osobną zaszyfrowaną migawkę z tagiem `zawertun-host`. Retencję repozytorium ustal niezależnie od lokalnej i okresowo uruchamiaj `restic check` oraz próbne `restic restore`. Trzymaj klucz odtworzenia w bezpiecznym miejscu poza serwerem. [Dokumentacja repozytoriów restic](https://restic.readthedocs.io/en/stable/045_working_with_repos.html)

Przy ustawionym RESTIC_REPOSITORY zadanie pobiera identyfikator z wyniku
konkretnej operacji backup. Następnie odczytuje całą migawkę przez
`restic --no-cache dump` i porównuje listę plików, rozmiary oraz SHA-256
z lokalnym wykazem, łącznie z samym wykazem i znacznikiem .complete.
Dane przechodzą przez potok bez rozpakowywania do katalogu roboczego.
Zaplanuj ruch powrotny o rozmiarze pełnej kopii także dla kopii
przyrostowej oraz czas na odczyt przed limitem usługi (6 godzin).
Niepowodzenie przerywa bieżącą rotację lokalną. Lokalny znacznik .complete
dotyczy tylko lokalnej kopii. Sukces zdalny wymaga wpisu
`Restic snapshot verified` i poprawnego zakończenia usługi.
Po awarii zachowaj kopię i sprawdź log usługi, dostęp do repozytorium
oraz `restic check`. Nie usuwaj automatycznie niezweryfikowanej migawki.

Do sprawdzenia lokalnej wersji restic na danych testowych uruchom
`python3 -B -m unittest discover -s tests -p test_restic_readback.py -v`.
Test używa tymczasowego repozytorium i nowego hasła. Wymaga programu
restic w PATH. Sprawdź, czy próba odtworzenia nie została pominięta.

## Odtwarzanie

Nowe migawki codzienne i tryb `backup.sh --migration` mają ten sam pełny format odtwarzania. Oba zawierają obrazy ext4, dumpy oraz stan kontenerów. Tryb migracyjny zapisuje osobny punkt przekazania bez automatycznego usuwania przez dzienną retencję i opcjonalnie pozostawia źródło zatrzymane. Użyj `restore-migration.sh --verify`, a następnie odtwarzania na pustym celu opisanego w [instrukcji migracji i rollback](MIGRATION.md).

Starsze migawki z plikiem `projects.tar.gz` zachowują projekty jako drzewa katalogów. Wymagają ręcznego odzyskiwania poszczególnych plików i logicznych danych bazy na izolowanej kopii. Do odzyskiwania ręcznego użyj bezpiecznego katalogu roboczego i narzędzi danej bazy. Przed jakąkolwiek podmianą zachowaj kopię aktualnych danych. Przy imporcie SQL nie kontynuuj po błędzie. Nie rozpakowuj niezaufanego archiwum jako root.

Jeśli kopia zawiera pustą gałąź danych, sprawdź, czy obrazy były zamontowane w jej oknie wykonywania. Po odzyskaniu sprawdź uprawnienia plików, działanie logowania i współdzielonych projektów, a także dostęp do bazy z poprawnego projektu. Próba techniczna powinna się odbywać bez publicznego ruchu oraz bez aktywnego konektora Cloudflare.

### Kontrola przed przywróceniem

Uruchom `sudo bash scripts/restore-migration.sh --verify /ścieżka/do/migawki`.
Weryfikator sprawdza sumy SHA-256 i odczytuje strumienie SQL do końca
w blokach po 1 MiB. Odrzuca uszkodzone archiwa gzip i puste zrzuty.
Przy braku baz użytkowników skrypt tworzy zrzut MariaDB z komentarzem.
Weryfikacja formatu nie sprawdza poprawności zapytań SQL ani możliwości
odtworzenia uprawnień. Przed przełączeniem wykonaj próbę przywrócenia
z niezależnej kopii na odizolowanym hoście.

### Repozytorium na tym samym dysku

Dla lokalnej ścieżki RESTIC_REPOSITORY skrypt przed wysłaniem sprawdza,
czy poza pełnym rozmiarem migawki zostanie 5 GiB rezerwy i dodatkowe 10%
na narzut (minimum 256 MiB). Sprawdzenie nie rezerwuje miejsca przed
innymi procesami. Katalog migawki i repozytorium nie mogą się zawierać.
Repozytorium na tym samym dysku pozwala odtworzyć wcześniejsze pliki,
ale nie zabezpiecza przed awarią nośnika. Chroniony katalog lokalny
zawiera także konfigurację operatora. Zachowaj osobno klucz odzyskiwania.
Retencja plików lokalnych nie usuwa migawek restic. Monitoruj wolne miejsce.

### Próba obu baz bez dostępu do sieci

Z katalogu zaufanej instalacji Compose uruchom
`sudo bash scripts/restore-postgres-trial.sh --with-mariadb`.
Skrypt wybiera ostatni katalog czasowy w backups/daily i weryfikuje manifest.
Korzysta z lokalnych identyfikatorów obrazów działających usług.
Przekazuje strumienie SQL do dwóch kolejnych kontenerów bez sieci
i bez wolumenów produkcyjnych. Po restartach sprawdza projekty, ograniczenia
PostgreSQL i identyczność listy baz użytkowników po obu stronach.
Nie wypisuje nazw baz. Tymczasowe systemy plików mają 128 MiB dla PostgreSQL
i 256 MiB dla MariaDB. Większe zrzuty wymagają osobnego środowiska.
Próba nie potwierdza haseł, grantów ani kompletności wierszy w każdej tabeli.

Aby sprawdzić konkretną migawkę odtworzoną z restic, uruchom skrypt
z osobnego katalogu z jednym podkatalogiem backups/daily/<czas UTC>.
Wskaż COMPOSE_FILE oraz COMPOSE_PROJECT_NAME z zaufanej instalacji.
Nie uruchamiaj Compose z konfiguracji znalezionej w kopii.
