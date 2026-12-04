# Zależności i rzeczywisty edytor — 4 grudnia 2026

## Follow-up CI

Run 47242869771 failed: the advisory database now reports GHSA-hrxw-jjj6-2g2j for DOMPurify <3.5.0, including the previous 3.4.18 patch. Updated to exactly 3.5.1 and Vite 7.3.8 (same-major development-tool security patch). `npm-frontend-after-2026-12-04.json` records a fresh **full** audit, including development packages; earlier JSON remains historical evidence. The build verifier rejects both old sanitizer versions. Source: https://github.com/advisories/GHSA-hrxw-jjj6-2g2j .

The production browser failure was a file-switch race in the regression: focusing the still-mounted JSON input immediately after clicking CSS could send completion shortcuts to the wrong model. The regression now awaits the requested file surface and rendered content before focusing its input. Assertions for actual CSS/HTML completions remain.

Zakres: nowe zmiany po0dcf7a9 na rust-core. Skan wersji zależności i test edytora, nie audyt obrazów/kernel ani test300 stron. Surowe wyniki JSON i graf Cargo są zapisane obok raportu.

## Frontend

Pierwszy npm audit wykrył2 affected packages (DOMPurify i zależny Monaco), moderate, związane z jednym [SAFE_FOR_TEMPLATES advisory](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q). Monaco0.58.0 deklaruje DOMPurify3.4.17, ale zawiera też własną kopię źródła i gotowy min bundle. Sam npm override nie usuwa tej kopii z plików publikowanych przez dawny copy script.

Zachowano Monaco0.58.0 i funkcje, przypięto DOMPurify3.4.18 i zmieniono import na pełny lazy ESM z dokładnym Vite aliasem sanitizera. [Release3.4.18](https://github.com/cure53/DOMPurify/releases/tag/3.4.18) zawiera poprawkę. Build blokuje załadowanie starej vendored kopii, usuwa wyłącznie generowane stare AMD assets i weryfikuje cały dist: brak3.4.17 i vendor/monaco, obecność3.4.18 oraz pięciu lokalnych workerów. npm audit backend i frontend po zmianie zwróciły0. CI próg podniesiono z high do moderate.

Istniejące14 smoke testów UI i54 testy Python przeszły. Production Playwright na lokalnym Chromium i prywatnym preview przeszedł: lazy chunk przed otwarciem pliku, edycja i zapis, ul>li*3, Ctrl+S, PHP, HTML/CSS completion, JSON/TypeScript diagnostics, rzeczywiste worker requests, brak AMD/CDN/page errors. Test używa wyłącznie mockowanego API na localhost, nie kont uczniów i nie serwera hostingu. Wykrył i naprawił stary onSave callback zamykany przez onMount: Ctrl+S po zmianie treści korzysta teraz z aktualnego callbacku przez ref. Native EditContext i textarea są wspierane przez locator bez zmiany ustawień edytora.

Odtwarzanie:

```sh
npm ci --prefix apps/frontend
npm run typecheck --prefix apps/frontend
npm run build --prefix apps/frontend
npm ci --prefix tests/browser
# Użyj Playwright Chromium albo jawnej lokalnej ścieżki:
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium node tests/browser/monaco-esm.mjs
```

Pełny all-language lazy chunk ma około4,2MB minified /1,09MBgzip, dist około16MB. To koszt klienta po otwarciu edytora, nie potwierdzenie budżetu serwera. Dalsze dzielenie języków wymaga pomiaru i zachowania funkcji. Pełny real-stack test z SFTP/terminalem nie był tu uruchamiany.

## Rust

OSV batch sprawdził208 wersji crates.io z Cargo.lock. W lock pozostał1 advisory: [RUSTSEC-2026-0459](https://rustsec.org/advisories/RUSTSEC-2026-0459.html) dla libsqlite3-sys0.37.0. **Nie oznaczamy go jako naprawionego.** Jest opcjonalnym zależnym pakietem SQLx i nie występuje w `cargo tree --workspace --target all` dla używanych features, także z dev/build. W runtime PostgreSQL nie jest budowany ani linkowany. SQLx pozostaje na publicznym, przypiętym API; nie wymieniano go na wewnętrzne niestabilne crate tylko w celu usunięcia wpisu z lock.

CI odmawia włączenia sqlx-sqlite/libsqlite3-sys oraz wykonuje OSV z jawnie wybranym aktywnym grafem; wszystkie locked findings pozostają w JSON. Dodanie SQLite wymaga zgodnego upstreamu i ponownego przeglądu. Skaner domyślnie zwraca failure dla dowolnego locked finding; `--active-only` zmienia wyłącznie politykę exit code, nie ukrywa wyników. Brak/niepoprawny wynik API lub pusty graf nie daje sukcesu. Trzy testy sprawdzają tę zasadę.

```sh
cargo tree --locked --manifest-path rust/Cargo.toml --workspace --target all \
 --prefix none --format '{p}' > /tmp/active-rust-dependencies.txt
python3 scripts/audit-rust-lock.py --resolved-tree /tmp/active-rust-dependencies.txt \
 --active-only --output /tmp/rust-osv.json
python3 -m unittest tests.test_rust_audit -v
```

Wynik0 aktywnych affected versions jest stanem bazy advisory w dacie sprawdzenia, nie dowodem braku wszystkich luk. Obrazy kontenerów, PHP extensions/system SQLite i rzeczywisty host wymagają osobnego skanu. Nie zmieniano produkcji.
