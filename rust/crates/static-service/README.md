# Eksperymentalna dostawa plików statycznych

Prywatny Unix socket obsługuje GET i HEAD pod `/public/<project-uuid>/<path>`.
Backend musi wcześniej zweryfikować domenę, właściciela, uprawnienia i bieżący stan projektu. Serwis nie jest serwerem autoryzacji i nie może być dostępny bezpośrednio dla użytkowników. Normalny tryb wymaga odrębnych zamontowanych systemów ext4; zwykłe katalogi służą wyłącznie izolowanym fixture.

## Semantyka HTTP

- Każde żądanie otwiera plik przez bezpieczny odczyt względem deskryptora projektu. Walidatory pochodzą z metadanych tego samego otwartego inode. Nie ma cache omijającego kontrolę dostępu lub bezpieczne otwarcie pliku.
- ETag jest słaby (`W/`): nie obiecuje identyczności bajtów modyfikowanych plików bez obliczania pełnego hasha. Last-Modified ma dokładność jednej sekundy.
- If-None-Match ma pierwszeństwo przed If-Modified-Since. Pasujący walidator zwraca 304 z pustym body. Content-Length w 304 opisuje pełną reprezentację, zgodnie z HTTP, zamiast syntetycznej wartości zero.
- GET obsługuje pojedynczy zakres `bytes=start-end`, `bytes=start-` lub `bytes=-suffix`. Odpowiedź 206 strumieniuje wyłącznie ten zakres z oryginalnego deskryptora. Wzrost lub podmiana ścieżki nie zwiększa liczby wysłanych bajtów. Poprawny zakres poza plikiem zwraca 416 z Content-Range `bytes */size`.
- Niepoprawne, wieloczęściowe, powtórzone lub nieobsługiwane Range są ignorowane i dają pełne 200. HEAD ignoruje Range i podaje rozmiar pełnej reprezentacji.
- If-Range nie uznaje słabego ETag ani jego wariantu bez prefiksu W za silny walidator. Data jest uznawana konserwatywnie tylko przy dokładnym dopasowaniu Last-Modified, niezmienionym ctime i wieku co najmniej 60 sekund. W pozostałych przypadkach serwis wysyła pełne 200.
- Domyślne limity kolejek, workerów i połączeń pozostają bez zmian. Strumień 206 utrzymuje sloty do zakończenia lub anulowania; 304 nie utrzymuje slotu na czas istnienia odpowiedzi. Keep-alive pozostaje domyślnie wyłączony do dalszych pomiarów.

Nie dodano cache tras, cache metadanych, kompresji, SPA fallback ani własnych stron błędów. Backend przekazuje dozwolone nagłówki warunkowe/Range i odpowiedzi206/304/416; integracja Node→Rust na prywatnym socket przeszła test. Feature flag pozostaje domyślnie wyłączony, a pełny odbiór publiczny/loop/ext4 jest nadal wymagany. Otwarcie deskryptora chroni tożsamość pliku i granice odczytu, lecz nie zapewnia migawki zawartości podczas zapisu do tego samego inode. Publikacja plików przez atomową podmianę jest zalecana.

## Testy

```sh
cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-static-service
cargo clippy --locked --manifest-path rust/Cargo.toml -p zawertun-static-service --all-targets -- -D warnings
```

Testy fixture obejmują warunkowe GET/HEAD, pojedyncze zakresy, granice i błędy zakresów, priorytet walidatorów, brak obejścia bezpiecznego otwarcia, podmianę inode, wzrost pliku oraz utrzymanie i zwalnianie slotów. Nie są testem pełnego stosu, HDD ani docelowego i5-4440.
