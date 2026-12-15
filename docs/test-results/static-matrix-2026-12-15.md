# Odczyt statyczny w lokalnym gnieździe Unix

Kod a425651. Wiersze fixed obejmują poprawkę brokera z tego raportu.
Arch Linux, i5-12450H, tmpfs, ciepły cache, 300 katalogów po 1 KiB.
Wspólny limit klienta i serwera to 4 logiczne CPU, 13 GiB, bez swap.
Trzy próby po 3000 żądań dla każdego stopnia. Pierwsza fala zsynchronizowana.
Liczby odpowiedzi to sumy. RPS udanych odpowiedzi, percentyle wszystkich
żądań i CPU serwera to mediany z trzech prób. RSS to najwyższy VmHWM.
CPU z różnicy taktów /proc w czasie fali, 100% oznacza jeden rdzeń.
Rzeczywiste I/O HDD nie było mierzone. Licznik read_bytes procesu jest
skumulowany od startu i zsumowany dla trzech prób. Bez OOM w cgroup.

Konfiguracja Rust oznacza liczbę odczytów, kolejkę, czas oczekiwania w ms
i keep-alive (1 włączony). Wszystkie 503 Rust odpowiadały queue_full.
Nie było przekroczeń czasu kolejki. Nie zmieniono domyślnych limitów.
Wynik 8-256-250-1 wymaga sprawdzenia na HDD przy zimnym cache.
Python old i fixed używają czterech pracowników. Inne błędy obejmują
odmowy połączenia i przerwanie zapisu klienta. Krótszy czas do błędu
obniża percentyle. Przed poprawką test twardego dowiązania w jednym
systemie plików zwracał 200, po poprawce 404. Brak kont, PHP i Caddy.

| Ustawienia | Klienci | OK | 503 | Inne | RPS | p50 ms | p95 ms | p99 ms | RSS KiB | CPU % | read_bytes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 4-128-1000-1 | 10 | 9000 | 0 | 0 | 11236.2 | 0.8 | 1.7 | 2.3 | 5128 | 50.8 | 0 |
| 4-128-1000-1 | 30 | 9000 | 0 | 0 | 11016.8 | 2.2 | 5.4 | 7.6 | 5700 | 51.5 | 0 |
| 4-128-1000-1 | 50 | 9000 | 0 | 0 | 10655.1 | 3.7 | 9.7 | 13.5 | 6560 | 48.9 | 0 |
| 4-128-1000-1 | 100 | 9000 | 0 | 0 | 10203.5 | 8.0 | 19.1 | 24.7 | 7492 | 47.6 | 0 |
| 4-128-1000-1 | 300 | 8799 | 201 | 0 | 8726.2 | 25.1 | 70.0 | 98.7 | 10968 | 45.6 | 0 |
| 4-256-250-1 | 10 | 9000 | 0 | 0 | 11165.5 | 0.8 | 1.7 | 2.4 | 5076 | 52.0 | 0 |
| 4-256-250-1 | 30 | 9000 | 0 | 0 | 10849.6 | 2.3 | 5.5 | 7.7 | 5636 | 51.5 | 0 |
| 4-256-250-1 | 50 | 9000 | 0 | 0 | 10726.5 | 3.9 | 9.4 | 12.9 | 6528 | 50.0 | 0 |
| 4-256-250-1 | 100 | 9000 | 0 | 0 | 9974.2 | 7.9 | 20.1 | 28.2 | 7528 | 47.9 | 0 |
| 4-256-250-1 | 300 | 8962 | 38 | 0 | 8570.5 | 25.1 | 70.4 | 100.4 | 12024 | 43.4 | 0 |
| 4-32-1000-0 | 10 | 9000 | 0 | 0 | 8055.6 | 1.1 | 2.1 | 2.7 | 5180 | 63.8 | 0 |
| 4-32-1000-0 | 30 | 9000 | 0 | 0 | 8023.0 | 3.4 | 6.8 | 8.9 | 5472 | 61.5 | 0 |
| 4-32-1000-0 | 50 | 9000 | 0 | 0 | 7830.4 | 5.8 | 11.4 | 14.3 | 5540 | 62.7 | 0 |
| 4-32-1000-0 | 100 | 9000 | 0 | 0 | 7477.4 | 12.3 | 24.3 | 30.5 | 5732 | 60.6 | 0 |
| 4-32-1000-0 | 300 | 8914 | 86 | 0 | 6594.3 | 38.6 | 78.1 | 101.8 | 6836 | 57.1 | 0 |
| 4-32-1000-1 | 10 | 9000 | 0 | 0 | 11204.2 | 0.8 | 1.7 | 2.3 | 5000 | 52.2 | 0 |
| 4-32-1000-1 | 30 | 9000 | 0 | 0 | 10847.5 | 2.3 | 5.4 | 7.9 | 5656 | 50.5 | 0 |
| 4-32-1000-1 | 50 | 8877 | 123 | 0 | 10418.4 | 3.8 | 9.6 | 13.2 | 6452 | 50.4 | 0 |
| 4-32-1000-1 | 100 | 9000 | 0 | 0 | 10078.3 | 7.9 | 19.4 | 28.0 | 7336 | 49.5 | 0 |
| 4-32-1000-1 | 300 | 8129 | 871 | 0 | 7894.7 | 25.0 | 70.1 | 95.5 | 11104 | 42.1 | 0 |
| 8-128-1000-1 | 10 | 9000 | 0 | 0 | 10858.1 | 0.8 | 1.7 | 2.4 | 5028 | 51.3 | 0 |
| 8-128-1000-1 | 30 | 9000 | 0 | 0 | 10875.4 | 2.3 | 5.5 | 7.7 | 5588 | 50.7 | 0 |
| 8-128-1000-1 | 50 | 9000 | 0 | 0 | 10611.7 | 4.0 | 9.5 | 13.5 | 6464 | 49.5 | 0 |
| 8-128-1000-1 | 100 | 9000 | 0 | 0 | 10058.1 | 7.5 | 20.3 | 28.9 | 7356 | 48.1 | 0 |
| 8-128-1000-1 | 300 | 8870 | 130 | 0 | 8760.2 | 25.1 | 70.2 | 100.3 | 11492 | 46.8 | 0 |
| 8-128-250-1 | 10 | 9000 | 0 | 0 | 11194.3 | 0.7 | 1.7 | 2.3 | 5064 | 52.2 | 0 |
| 8-128-250-1 | 30 | 9000 | 0 | 0 | 10613.1 | 2.4 | 5.6 | 7.7 | 5644 | 47.8 | 0 |
| 8-128-250-1 | 50 | 9000 | 0 | 0 | 10487.8 | 3.9 | 9.6 | 13.2 | 6556 | 52.3 | 0 |
| 8-128-250-1 | 100 | 9000 | 0 | 0 | 10140.5 | 7.7 | 19.4 | 27.9 | 7544 | 50.7 | 0 |
| 8-128-250-1 | 300 | 8971 | 29 | 0 | 8648.9 | 25.1 | 71.1 | 105.2 | 11100 | 47.1 | 0 |
| 8-256-250-1 | 10 | 9000 | 0 | 0 | 10988.9 | 0.8 | 1.8 | 2.4 | 5024 | 48.3 | 0 |
| 8-256-250-1 | 30 | 9000 | 0 | 0 | 10960.4 | 2.3 | 5.3 | 7.7 | 5632 | 51.1 | 0 |
| 8-256-250-1 | 50 | 9000 | 0 | 0 | 10322.5 | 3.7 | 10.2 | 14.3 | 6628 | 51.0 | 0 |
| 8-256-250-1 | 100 | 9000 | 0 | 0 | 10150.5 | 7.7 | 19.7 | 25.9 | 7576 | 47.8 | 0 |
| 8-256-250-1 | 300 | 9000 | 0 | 0 | 8866.7 | 25.1 | 70.3 | 100.3 | 11616 | 47.3 | 0 |
| fixed | 10 | 6709 | 2276 | 15 | 2686.0 | 2.8 | 3.8 | 4.2 | 23480 | 125.3 | 0 |
| fixed | 30 | 1304 | 451 | 7245 | 2243.2 | 1.0 | 6.2 | 7.8 | 23560 | 115.8 | 0 |
| fixed | 50 | 1322 | 521 | 7157 | 2229.3 | 2.2 | 8.6 | 11.4 | 23704 | 112.2 | 0 |
| fixed | 100 | 906 | 1141 | 6953 | 1429.7 | 5.6 | 15.1 | 20.3 | 23704 | 90.5 | 0 |
| fixed | 300 | 328 | 1273 | 7399 | 535.6 | 14.5 | 41.2 | 55.7 | 23704 | 47.8 | 0 |
| old | 10 | 6522 | 2397 | 81 | 2726.6 | 2.7 | 3.7 | 4.2 | 23948 | 125.9 | 0 |
| old | 30 | 1344 | 520 | 7136 | 2275.9 | 1.0 | 6.1 | 7.8 | 24216 | 114.4 | 0 |
| old | 50 | 1355 | 642 | 7003 | 2306.6 | 2.3 | 8.4 | 11.2 | 24044 | 113.7 | 0 |
| old | 100 | 975 | 1077 | 6948 | 1541.2 | 5.5 | 14.3 | 20.5 | 24256 | 92.7 | 0 |
| old | 300 | 302 | 1373 | 7325 | 504.7 | 14.4 | 40.4 | 57.1 | 24176 | 42.9 | 0 |

## Powtórzenie jednej próby

Zbuduj cargo build --locked --release --manifest-path rust/Cargo.toml -p zawertun-static-service.
Dla Pythona pomiń wszystko od --keepalive do końca. Dla Rust bez
keep-alive usuń --keepalive i ustaw ZAWERTUN_STATIC_KEEP_ALIVE=0.

```bash
systemd-run --user --scope --quiet -p MemoryMax=13G -p MemorySwapMax=0 -p CPUQuota=400% -- \
 taskset --cpu-list 0-3 python3 tests/bench_storage_baseline.py --verify-target-limits \
 --synchronize-first-wave --concurrency 10 30 50 100 300 --keepalive --server-command env \
 ZAWERTUN_EXPERIMENTAL_STATIC=1 ZAWERTUN_STATIC_ALLOW_UNMOUNTED=1 \
 ZAWERTUN_STATIC_WORKERS=8 ZAWERTUN_STATIC_QUEUE=256 ZAWERTUN_STATIC_WAIT_MS=250 \
 ZAWERTUN_STATIC_KEEP_ALIVE=1 rust/target/release/zawertun-static-service '{base}/projects' '{socket}'
```

## Transport Node i Rust

Osobna próba obejmuje funkcje backendu sprawdzające host i treść oraz
rzeczywisty proces Rust na prywatnym gnieździe. Nie uruchamia Fastify,
SQL ani Cloudflare. Po pięciu falach po 300 żądań następuje 60 sekund z
30 klientami. Pierwsza próba przy ustawieniu 8-256-250-1 miała 3 odpowiedzi
502 i jeden błąd transmisji na 1 760 235 żądań. Przy aktywnym połączeniu
twardy limit 15 sekund mógł przerwać kolejne żądanie. Czytnik informuje
teraz o zamknięciu w ostatniej sekundzie, zachowując twardy limit.
Pierwsze powtórzenie przy równoległej kompilacji zakończyło się wynikiem
1 263 655/1 263 655, p50/95/99 wyniosły 2/4/5 ms. Różne obciążenia
procesora uniemożliwiają przypisanie zmiany RPS poprawce. Brak ponowień.
Test trwa minutę, wymagany test pełnej platformy trwa co najmniej godzinę.

```bash
cd apps/backend
systemd-run --user --pipe --collect --wait --working-directory="$PWD" \
 -p MemoryMax=13G -p MemorySwapMax=0 -p CPUQuota=400% -p AllowedCPUs=0-3 \
 -p RuntimeMaxSec=100 \
 --setenv=ZAWERTUN_RUST_STATIC_TEST_BIN="$PWD/../../rust/target/release/zawertun-static-service" \
 "$(command -v node)" --import tsx test/static-wave.mjs
```

Kolejna próba bez kompilacji zakończyła się błędem. W fali 300 klientów
było 12 odpowiedzi 503, chociaż późniejsza minuta z 30 klientami miała
1 380 145 poprawnych odpowiedzi przy 23 002 RPS. Po dodaniu kolejki
przed SQL wszystkie pięć fal zakończyło się po 300 poprawnych odpowiedzi.
Minuta z 30 klientami dała 1 174 974 poprawne odpowiedzi (19 583 RPS),
p50/95/99 wyniosły 2/4/5 ms. Szczyt pamięci całej jednostki wyniósł
124,2 MiB. To pojedyncze pomiary. Koszt kolejki wymaga ponownego
pomiaru na serwerze testowym. W tej próbie SQL zastępują przygotowane
obiekty projektów. Nie zmieniono limitów produkcyjnych.

## Python przez ten sam transport

W powyższym poleceniu dodaj argument `python` po `test/static-wave.mjs`.
W tym wariancie lokalny skrypt tworzy tymczasowe katalogi i uruchamia
BoundedStorageServer. Nie korzysta z produkcyjnego gniazda ani wolumenów.
Trzy równoległe odczyty dały 74 066 poprawnych odpowiedzi na 74 195,
127 błędów 503 i 2 błędy 502. Przy dwóch odczytach pierwsza minuta
dała 72 559 poprawnych odpowiedzi bez błędów, p50/95/99 25/28/30 ms.
Pozostawiamy dwa z czterech miejsc na kończenie pracy wątków i operacje
brokera. To ograniczenie dotyczy jednego procesu backendu i nie daje
gwarancji dostępności przy innych obciążeniach.

Druga minuta Pythona z dwoma miejscami w wersji cbc1267 dała 70 627
poprawnych odpowiedzi bez błędów, p50/95/99 wyniosły 24/33/83 ms.
Dodatkowy lokalny przebieg z Fastify inject, syntetycznym katalogiem tras
w pamięci i rzeczywistym brokerem Python trwał 180 s przy 30 klientach.
Wynik to 217 538/217 538, około 1208 RPS, p50/95/99 25/29/32 ms.
Szczyt pamięci całej jednostki wyniósł 184,7 MiB. To pomiar komponentów
bez SQL, PHP, TLS i dysku HDD. Nie zastępuje testu odbiorczego.
