# Static HTTP semantics — 4 grudnia 2026

Gałąź rust-core, baza runtime a87b3ed i następne zmiany Static Service. To testy poprawności/izolacji i integracji protokołu, nie pomiar pojemności300 stron.

## Wykonane

- 24 testy static crate przeszły: 2 parsera representation,10 nowych scenariuszy conditional/Range,6 istniejących HTTP i6 listener. Clippy przeszedł.
- Backend:11 testów staticDelivery/staticTransport przeszło, następnie17 z executionMode. Istniejący frontend przeszedł typecheck i build; nowy formularz wyboru trybu podlega ponownemu build/CI.
- Rzeczywisty proces Rust na prywatnym Unix socket:1/1 integracja Node→Rust przeszła, bez pominięcia. Sprawdzono GET200, weak ETag/Last-Modified, If-None-Match304, Range206 z dokładną zawartością i Content-Range,416, fallback200 po słabym If-Range, Host, zatrzymany projekt, symlink i traversal. Katalogi fixture nie są loop/ext4.

Odtwarzanie:

```sh
cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-static-service
cargo build --locked --manifest-path rust/Cargo.toml -p zawertun-static-service
cd apps/backend
ZAWERTUN_RUST_STATIC_TEST_BIN="$PWD/../../rust/target/debug/zawertun-static-service" \
 node --import tsx --test test/staticRust.integration.ts
node --import tsx --test test/staticDelivery.test.ts test/staticTransport.test.ts test/executionMode.test.ts
```

## Polityka HTTP

- GET/HEAD używają metadanych otwartego, zweryfikowanego deskryptora. Weak ETag zawiera metadane inode/mtime/ctime/size, nie jest hashem całego pliku ani gwarancją spójnej kopii przy zapisie tego samego inode w czasie odczytu.
- If-None-Match ma pierwszeństwo przed If-Modified-Since; niepoprawne INM nie przechodzi przypadkowo do IMS.304 bez body zachowuje poprawny rozmiar reprezentacji w prywatnym serwisie.
- Jeden zakres byte (w tym suffix/open) daje206; poprawny zakres poza plikiem daje416. Malformed/multiple ranges są ignorowane jako200, co jest dozwoloną polityką HTTP. HEAD ignoruje Range. Słaby ETag nie spełnia silnego If-Range; daty są przyjmowane zachowawczo.
- Backend przepuszcza tylko Range/If-Range/If-None-Match/If-Modified-Since o ograniczonej długości. Cookies, Authorization, Host i inne nagłówki nie trafiają do storage. Odpowiedź nie przepuszcza Set-Cookie ani dowolnych nagłówków upstreamu.
- Każde żądanie nadal przechodzi bieżące sprawdzenie projektu, blokady właściciela (join users w tej samej kwerendzie) i Host przed kontaktem z Rust, również dla304. Brak cache routingu nie może obsłużyć zatrzymanego projektu z kopii. Cache-Control pozostaje no-cache; bezpieczny CDN purge/invalidation nie jest jeszcze wdrożony.
- Backend zachowuje503 przy przeciążeniu i dodaje Retry-After1, zamiast zmieniać je w502. Nie zwiększono kolejek ani workerów, keepalive pozostaje opcjonalny i domyślnie wyłączony po wcześniejszych wynikach błędów.
- Nowe statyczne projekty muszą korzystać z trybu bez kontenera; existing static/docker zachowują obsługę i nie są migrowane. PHP pozostaje Docker.

## Braki odbioru

Brak nowych pomiarów RPS/latency/CPU/RAM/HDD, metadata/route cache, kompresji, SPA fallback, custom error pages i nowego testu keepalive. Brak rzeczywistych loop mountów/SELinux z tą wersją, pełnego200+100, soak60min i awarii całego stosu. Nie włączono feature flag na serwerze. Przed cache/CDN potrzebny pojedynczy właściciel zmian routingu i potwierdzane unieważnienie; TTL sam nie wystarcza do zapewnienia odmowy dla zatrzymanej strony.
