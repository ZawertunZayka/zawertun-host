# Eksperymentalne porównanie odczytu statycznego — 2 grudnia 2026

Porównanie wykonano kolejno tym samym skryptem `tests/bench_storage_baseline.py`: 3000 lokalnych żądań na stopień, 300 syntetycznych katalogów i pliki 1 KiB w ciepłym cache tmpfs. Urządzenie to i5-12450H (12 procesorów logicznych), Linux Arch; obciążone współdzielonym komputerem. Python używa obecnego `StorageHandler` i `BoundedStorageServer`, z wyłączonym sprawdzaniem mountu wyłącznie w procesie fixture; Rust używa release build eksperymentalnego `zawertun-static-service`. Oba serwery działały osobno przez Unix socket, z limitem czterech równoczesnych odczytów.

| Implementacja | Równoległość | HTTP 200 | HTTP 503 | Błędy klienta | Sukcesy/s | p95 | p99 | VmHWM |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Python | 1 | 3000 | 0 | 0 | 1644,5 | 0,798 ms | 1,392 ms | 22 284 kB |
| Rust | 1 | 3000 | 0 | 0 | 7923,3 | 0,199 ms | 0,269 ms | 4 372 kB |
| Python | 4 | 2606 | 394 | 0 | 1991,4 | 3,023 ms | 3,868 ms | 23 796 kB |
| Rust | 4 | 3000 | 0 | 0 | 7957,4 | 0,844 ms | 1,062 ms | 5 124 kB |
| Python | 16 | 326 | 130 | 2544 | 1669,5 | 7,476 ms | 16,741 ms | 23 796 kB |
| Rust | 16 | 2994 | 6 | 0 | 7543,0 | 4,006 ms | 5,598 ms | 5 576 kB |

Latencje i sukcesy/s obejmują tylko prawidłowe odpowiedzi HTTP 200. W ostatnim stopniu Python błędy klienta to `BlockingIOError` podczas połączenia. Czas CPU procesu brokera w kolejnych stopniach wyniósł odpowiednio 164/165/24 ticki dla Pythona i 22/26/27 dla Rust (`CLK_TCK=100`); fizyczny odczyt w obu wyniósł zero bajtów. Dane surowe: [Python](static-python-2026-12-02.json), [Rust](static-rust-2026-12-02.json).

Jest to pojedynczy przebieg syntetyczny, a nie wynik całej platformy, docelowego i5-4440, HDD, PHP, PostgreSQL, Caddy ani sieci. Rust nie implementuje operacji zapisu, montowania ani pełnej kontroli dostępu i ma inną politykę kolejki oraz ostrzejsze odrzucanie hardlinków. Porównanie wskazuje, że dalsza praca nad wydzielonym odczytem może być uzasadniona; nie potwierdza zgodności usług ani gotowości do wdrożenia. Potrzebne są próby powtórne na docelowej klasie sprzętu oraz testy pełnego stosu, izolacji i rollbacku.

```sh
python3 tests/bench_storage_baseline.py
cargo build --release --locked --manifest-path rust/Cargo.toml -p zawertun-static-service
python3 tests/bench_storage_baseline.py --server-command env ZAWERTUN_EXPERIMENTAL_STATIC=1 ZAWERTUN_STATIC_ALLOW_UNMOUNTED=1 "$PWD/rust/target/release/zawertun-static-service" '{base}/projects' '{socket}'
```
