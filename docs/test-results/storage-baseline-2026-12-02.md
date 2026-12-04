# Lokalny mikropomiar brokera plików — 2 grudnia 2026

Punkt odniesienia dotyczy istniejącego brokera Python z `scripts/storage.py`, obiekt Git pliku `fb83c1f94c243335a0688ed52261739cb5ab709f`, stan repozytorium `d8eb779f0f1033893674731f1a3ae425bb70b950` przed pracami Rust. Uruchomiono polecenie:

```sh
python3 tests/bench_storage_baseline.py
```

Test uruchamia rzeczywisty `BoundedStorageServer` i `StorageHandler` w procesie potomnym, wyłącznie na nowym sokecie Unix w katalogu tymczasowym. Tworzy 300 katalogów projektów z różnymi UUID i plikami 1 KiB, wykonuje po 300 żądań rozgrzewających, a następnie po 3000 żądań GET na każdym poziomie równoległości. Dla katalogów fixture zastępuje test mountu wynikiem pozytywnym wyłącznie w procesie testowym; nie tworzy obrazów ext4 ani nie potrzebuje roota. Klient i broker działają na tym samym komputerze; pliki są w `/tmp` na tmpfs, w ciepłym cache.

Środowisko: Intel Core i5-12450H (12 procesorów logicznych), Linux 7.2.11-arch1-1, Python 3.14.8, współdzielony komputer z innymi procesami. To inne urządzenie niż docelowy i5-4440 z dyskiem HDD.

| Równoległe żądania | HTTP 200 | HTTP 503 | Błędy klienta | Sukcesy/s | p50 sukcesów | p95 sukcesów | p99 sukcesów |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 3000 | 0 | 0 | 1625,5 | 0,544 ms | 0,815 ms | 1,360 ms |
| 4 | 2610 | 388 | 2 BrokenPipe | 1646,4 | 2,201 ms | 3,737 ms | 4,637 ms |
| 16 | 390 | 139 | 2466 BlockingIO, 5 BrokenPipe | 1411,8 | 6,914 ms | 10,482 ms | 14,409 ms |

Najwyższy `VmHWM` brokera wynosił 23 520 kB (około 23 MiB). Przy kolejnych stopniach czas trwania wynosił 1,846 s, 1,585 s i 0,276 s, a przyrost czasu CPU brokera odpowiednio 164, 200 i 33 ticki przy `CLK_TCK=100`. Liczniki `/proc/<pid>/io` wskazały zero fizycznych bajtów odczytu i zapisu. Pomiar nie obejmuje kosztu generowania fixture i rozgrzewania cache. Statystyki latencji obejmują wyłącznie udane odpowiedzi; wskaźnik sukcesów/s nie obejmuje odrzuconych żądań.

Wyniki są próbką jednego przebiegu, zależą od obciążenia komputera i sposobu kolejkowania soketu. `BlockingIOError` oznacza błąd klienta podczas łączenia/przesyłania przy tej implementacji klienta i nie jest odpowiedzią HTTP 503. Nie są to wyniki dla 300 aktywnych użytkowników, stron PHP, Caddy, bazy danych, bezpieczeństwa izolacji, HDD ani całej platformy. Lokalny daemon Docker nie był dostępny; nie uruchomiono testu porównawczego całego stosu. Wcześniejszy izolowany przebieg Ubuntu dla dwóch użytkowników opisał [raport integracyjny](ubuntu-server-integration-2026-12-02.md), bez danych RPS lub p95/p99.

Skrypt oferuje opcję `--server-command` dla przyszłego eksperymentalnego serwera: argumenty `{socket}` i `{base}` są zastępowane nowymi ścieżkami testowymi. Serwer musi obsłużyć GET `/public/<uuid>/index.html` przez ten soket i czytać `{base}/projects/<uuid>` bez uprzywilejowanych mountów. Wspólny fixture pozwala porównać obie implementacje, lecz wynik Rust nie może zostać przedstawiony jako wzrost wydajności systemu przed weryfikacją identycznego protokołu, ograniczeń, izolacji i próbami całego stosu. W przypadku serwerów wieloprocesowych metryki `/proc` obejmują tylko proces wskazany przez skrypt.
