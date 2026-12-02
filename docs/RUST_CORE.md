# Rust core — etap eksperymentalny

Gałąź `rust-core` zawiera samodzielny workspace `rust/`. Istniejące API Fastify, broker storage i ograniczony broker Docker pozostają źródłem prawdy; instalator i Compose ich nie zastępują. Migracja kont, projektów, haseł, obrazów i bazy nie jest wykonywana. Funkcjonalne Entra OIDC, TOTP, PostgreSQL, MariaDB, Caddy i frontend pozostają w obecnej implementacji.

## Zawartość

- `zawertun-storage-read`: otwiera regularne pliki względnie do deskryptora projektu przez Linux `openat2`, bez symlinków, hardlinków i przejść przez montowania, z limitem 20 MiB. Wywołujący musi wybrać zaufany katalog projektu, sprawdzić dostęp i ograniczyć strumień do zweryfikowanego rozmiaru. Brak `openat2` powoduje odmowę. Katalog projektu nie może być kontrolowany przez użytkownika na poziomie katalogu nadrzędnego.
- `zawertun-static-service`: eksperymentalny serwer Axum tylko dla GET/HEAD `/public/<uuid>/<ścieżka>` na osobnym sokecie Unix. Strumieniuje dane, ogranicza cztery jednoczesne odpowiedzi i odrzuca nadmiar. Nie implementuje API zapisu, archiwów, mountu ani uwierzytelniania; dlatego nie jest zamiennikiem obecnego brokera i nie wolno podłączać go do produkcyjnego backendu.
- `zawertun-scheduler`: biblioteka ograniczająca kolejkę i jednoczesne operacje oraz łącząca starty tego samego UUID. Oddzielenie rezultatu klienta od wykonania zapobiega zbyt wczesnemu zwolnieniu slotu po rozłączeniu. Nie zarządza Dockerem i nie dokonuje rezerwacji zasobów. Rzeczywista operacja musi ponownie sprawdzić uprawnienia, stan projektu i zasoby po oczekiwaniu; gateway musi osobno ograniczyć liczbę oczekujących połączeń.
- `zawertun-resource-policy`: pobiera dane pamięci, load average i Linux PSI dla CPU, pamięci i I/O oraz sprawdza jawne progi. Brak lub błąd metryki powoduje odmowę. Pomiar jest tylko chwilowym odczytem; nie rezerwuje zasobów, nie uwzględnia efektywnego limitu cgroups i nie może samodzielnie podejmować decyzji o uruchomieniu kontenera. Odczyt jest blokujący i w Tokio wymaga wydzielonego zadania blokującego.

PHP-FPM w obecnym obrazie już korzysta z `ondemand`. Obecny broker runtime ma ograniczony interfejs do Docker Socket. Uruchamianie kontenerów na żądanie wymaga dodatkowego gateway, rozróżnienia ręcznie zatrzymanego projektu od projektu uśpionego, koordynacji żądań w trakcie zatrzymania oraz zasad dla terminala, SFTP i zadań w tle. Zmiana sposobu routingu ani restart policy bez tych elementów może naruszyć istniejące funkcje i izolację.

## Testy i pomiary

Wymagany Linux z obsługą `openat2` i testowany Rust 1.99.1. Na maszynie programisty, bez dostępu do stosu produkcyjnego:

```sh
cargo test --locked --workspace --manifest-path rust/Cargo.toml
cargo clippy --locked --workspace --all-targets --manifest-path rust/Cargo.toml -- -D warnings
python3 -m unittest discover -s tests -p test_storage.py
```

[Porównanie odczytu](test-results/static-rust-comparison-2026-12-02.md) obejmuje tymczasowe dane i zawiera dokładne polecenia. Nie jest testem PHP, całego API, 300 kont, HDD ani targetu i5-4440. Wyniki pełnego stosu muszą zostać zebrane w oddzielnym środowisku na porównywalnym sprzęcie; `tests/php-300-load.mjs` wymaga oznaczonej jednorazowej VM.

## Migracja i rollback

Ta rewizja niczego nie migruje i nie wymaga zmiany produkcyjnej bazy. Przed każdą przyszłą integracją trzeba przygotować zweryfikowaną kopię migracyjną, utrzymać zgodność tabel i sesji Entra, przeprowadzić testy różnicowe protokołu, izolacji, zmian danych, rebootu i pełnego odtworzenia. Nowy komponent musi być domyślnie wyłączony i mieć możliwość wycofania ruchu do poprzedniego brokera. Wszelkie dane zapisane po przełączeniu należy uwzględnić przed odtwarzaniem starszej kopii. Szczegóły obecnych kopii i przywracania są w [MIGRATION.md](MIGRATION.md) i [BACKUPS.md](BACKUPS.md).
