# Runtime intent / resource budget — 4 grudnia 2026

Zakres: biblioteki eksperymentalne gałęzi rust-core, bazowy commit 175a645 i zmiany w następnym commicie integracji. Brak wdrożenia i dostępu do serwera produkcyjnego.

## Środowisko i ograniczenia

Lokalny Arch Linux, inny procesor niż docelowy i5-4440. Testy poprawności nie były ograniczonym do 4 CPU/13 GiB testem obciążenia. Fake Docker adapter nie uruchamia kontenerów. Dane PostgreSQL na tymczasowym tmpfs nie reprezentują HDD.

PostgreSQL 17.12 skompilowano z oficjalnego archiwum po sprawdzeniu SHA-256 publikowanego obok archiwum (`9cf136a703d8ee2f83465c43be4e9e8e7930c82b0bfba13be7e2537be769ac55`). Instalacja wyłącznie w /tmp, bez usług systemowych. Test tworzy własny cluster, prywatny Unix socket 0700, listen_addresses pusty i 12 połączeń; cleanup zatrzymuje i usuwa tylko własny cluster.

## Przebiegi

- `cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-runtime-inspector`: pozytywny wynik. Osiem testów budget, test kompozycji controller+budget, pięć testów guard, osiemnaście scenariuszy controller oraz istniejące testy inspectora i writer lock. PostgreSQL w zwykłym workspace bez zmiennej socket jest pomijany — nie traktować go jako wykonanej integracji.
- `POSTGRES_BIN_DIR=/tmp/zh-pg-1712-build/install/bin tests/runtime-store-postgres.sh`: **2/2 integracje przeszły**. Guard: 0,12 s, store: 1,51 s w tym przebiegu (czas testu, nie latency platformy).
- Guard z realnym SQLx sprawdził brak bootstrapu, owner mismatch, manual stop/CAS, enable, disabled, ban bez terminu, wygasły ban, legacy drift i zamknięty pool. Store sprawdził także 300 syntetycznych rekordów, paginację i współbieżny CAS.
- Test kompozycji utrzymuje pierwszy start w toku, odrzuca drugi przy pełnym ledger, kończy pierwszy, potwierdza stop i uruchamia drugi bez zbędnego reconcile. Rezerwacje nie są zwalniane na timeout ani Drop.
- Clippy workspace z `-D warnings` przeszedł przed zmianami Static Service; cały workspace podlega ponownemu CI po publikacji.

## Pozostałe warunki

Nie potwierdzono operacji Bollard z prawdziwym Dockerem, odtwarzania inventory, zgodności profili z HostConfig, wyłączenia starych mutatorów, atomiczności DB↔Docker, PHP gateway i podtrzymania wszystkich prawdziwych leases. Nie sprawdzono 300 kont, 200+100 stron, OOM, HDD, 60 min, pełnego backup/restore ani pojemności docelowego sprzętu. Nowy osobny PostgreSQL job CI wykonuje obie integracje z jednorazową bazą bez TCP; pełny CI wynik należy odczytać z konkretnego commitu.
