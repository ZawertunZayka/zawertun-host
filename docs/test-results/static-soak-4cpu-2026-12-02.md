# Krótki test ciągły statycznego Rust — 2 grudnia 2026

Ten test mierzy pojedynczy proces eksperymentalnego serwera Rust/Axum przez trzy kolejne fazy po 20 000 żądań (razem 60 000) przy równoległości 16. Ten sam proces działał we wszystkich fazach. Klient i serwer korzystali z tymczasowych katalogów z 300 syntetycznymi projektami i plikami 1 KiB w `/tmp` (tmpfs, ciepły cache), przez osobny Unix socket, bez danych produkcyjnych. Pierwsze 16 klientów w każdej fazie synchronizowało start. Ścieżki traversal, symlink, hardlink i nieznany UUID zwróciły 404; HEAD zwrócił 200 bez treści.

Pomiar wykonano przed dodaniem obecnego ogranicznika połączeń; ponowne uruchomienie na nowszej wersji mierzy inny binarny artefakt i może dać inne wyniki.

Scope systemd użytkownika obejmował klienta i serwer, z `cpu.max=400000 100000`, powinowactwem CPU `0,1,2,3` (cztery logiczne CPU), `memory.max=13958643712` (13 GiB) i `memory.swap.max=0`. Jest to współdzielony komputer i5-12450H; ograniczenie nie emuluje wydajności i5-4440 ani HDD. SHA-256 badanego pliku Rust: `fe79e1891f7400cb2f82ca0c0040f112bf6a15b2e5cc39185593f8604fde52f1`; skrypt pomiarowy: `a15b41255cd783046beb299c09ccc7adef3b36c828dd1772b09a73c2e8503e2a`.

| Faza | Czas | HTTP 200 | Błędy i 503 | Sukcesy/s | p95 | p99 | RSS serwera przed → po | Szczyt RSS serwera |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 3,129 s | 20 000 | 0 | 6392,0 | 4,253 ms | 5,451 ms | 4 244 → 5 588 kB | 5 620 kB |
| 2 | 2,791 s | 20 000 | 0 | 7166,0 | 3,885 ms | 5,050 ms | 5 588 → 5 704 kB | 5 748 kB |
| 3 | 2,867 s | 20 000 | 0 | 6975,4 | 3,985 ms | 5,200 ms | 5 704 → 5 716 kB | 5 748 kB |

Percentyle obejmują odpowiedzi 200; w tym przebiegu nie było innych wyników. CPU serwera wynosiło kolejno 206, 183 i 186 ticków przy `CLK_TCK=100`; klient nie jest wliczony. Szczyt `memory.peak` całego scope z klientem i fixture wyniósł 68 825 088 bajtów. W `memory.events` wartości `oom` i `oom_kill` pozostały zero; `read_bytes` serwera nie wzrosło, bo dane były w tmpfs.

To krótka próba obciążeniowa trwająca około dziewięciu sekund plus przygotowanie. Niewielki wzrost RSS i brak OOM w tym przebiegu nie dowodzą braku wycieków pamięci. Wynik nie obejmuje autoryzacji, backendu, sieci Cloudflare, kontenerów PHP, PostgreSQL, Caddy, danych rzeczywistych, pracy HDD, realnej izolacji kont, długotrwałego obciążenia ani odzyskiwania po awarii. `ZAWERTUN_STATIC_ALLOW_UNMOUNTED=1` użyto wyłącznie do izolowanych fixture. Szczegóły danych: [JSON](static-soak-4cpu-2026-12-02.json).

Powtórzenie na Linuksie z systemd user i cgroups v2:

```sh
cargo build --release --locked --manifest-path rust/Cargo.toml -p zawertun-static-service
./tests/soak_static_scope.sh
```
