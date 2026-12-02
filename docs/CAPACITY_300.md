# Odbiór 300 stron PHP

Cel oznacza 300 jednocześnie uruchomionych projektów PHP, a nie tylko kont uczniowskich. Samo działanie kontenerów nie określa liczby jednoczesnych żądań ani czasu odpowiedzi. Wynik należy podawać razem z profilem ruchu i zmierzonym wykorzystaniem zasobów.

Zmiany w kodzie pozwalają ustawić `MAX_RUNNING` maksymalnie na 300, ale wartość domyślna pozostaje 60. Broker sprawdza pamięć każdego działającego kontenera i odmawia uruchomienia, gdy suma limitów narusza `HOST_MEMORY_RESERVE_MB`. Nie zmniejszać limitów pamięci kontenerów ani rezerwy hosta wyłącznie po to, aby przejść kontrolę: ustawienia PHP, rzeczywiste aplikacje i jednoczesne obciążenie muszą się w nich mieścić.

Przy obecnym limicie 128 MiB na projekt, 300 projektów wymaga 37,5 GiB samych limitów kontenerów. Obecny host ma około 13 GiB RAM. Mniejszy limit procesu PHP może wywołać OOM lub błędy aplikacji, więc nie jest automatycznym rozwiązaniem. Cztery CPU są współdzielone przez wszystkie projekty i platformę.

Osobny problem to dysk: 300 × 1200 MiB to 351,6 GiB aktywnych alokacji, podczas gdy globalny limit obrazów to 120 GiB. Bazy, archiwa i kopie zapasowe zajmują dodatkowe miejsce; MariaDB ma osobny współdzielony obraz i nie zapewnia indywidualnej twardej kwoty. Pełne gwarancje przestrzeni wymagają odpowiedniej pojemności, kwot baz i przetestowanego odtwarzania kopii.

Odbiór należy wykonać na odizolowanej maszynie o porównywalnych zasobach, bez danych produkcyjnych. Wykonać 300 projektów PHP, zmierzyć pamięć i CPU przy bezczynności oraz podczas uzgodnionego ruchu, osobno przetestować żądania z bazą, przesyłanie plików, panel administracyjny, reboot, izolację i reakcję na brak zasobów. Zebrać błędy HTTP, opóźnienia p50/p95/p99, OOM, restarty kontenerów, użycie CPU/RAM/dysku i zachowanie zdrowia platformy. Weryfikacja rzeczywistego logowania Entra wymaga osobnej próby z kontem szkolnym; test syntetyczny nie powinien masowo obciążać Microsoft ani Cloudflare.

Obecne testy jednostkowe sprawdzają zachowanie limitów i ograniczanie równoległości dla 300 syntetycznych pozycji. Nie potwierdzają osiągów 300 kontenerów, wydajności 4 CPU, rzeczywistego opóźnienia stron ani bezpieczeństwa przy obciążeniu.

## Wstępny test na jednorazowej VM

`tests/php-300-load.mjs` wymaga roota, zmiennej `ZAWERTUN_DISPOSABLE_STACK=true` i zwykłego pliku `/etc/zsti-disposable-test` należącego do roota. Wykonuje żądania wyłącznie do lokalnego stosu `https://localhost:8443` i `http://127.0.0.1`; wymaga `AUTH_MODE=legacy`, zamkniętej rejestracji, domeny testowej `zawertun.com`, zdrowego stosu oraz osobnej bazy i danych. Skonfiguruj limity na testowanej maszynie tak, by 300 rezerwacji i rezerwa hosta mogły się w niej zmieścić. Przy pięciu projektach i 1200 MiB na konto pierwszy projekt zajmuje 240 MiB; same obrazy 300 projektów potrzebują około 70 GiB plus rezerwa dysku.

```sh
sudo env ZAWERTUN_DISPOSABLE_STACK=true node tests/php-300-load.mjs
```

Skrypt tworzy 300 syntetycznych użytkowników i sesji bez rejestracji Entra, zakłada projekty przez API, a następnie wysyła po jednym jednoczesnym lokalnym żądaniu do każdego projektu. Zapisuje wyniki, czasy i próbki zasobów w `/var/lib/zawertun-test-evidence/php-300-*/results.json`. Wykrywa odmowę limitu lub błąd HTTP jako niepowodzenie; usuwa wyłącznie dane swoich fixture, a gdy nie może bezpiecznie ustalić ich stanu, zapisuje identyfikatory do ręcznego przeglądu. Dla ochrony danych uruchamiaj go tylko na przeznaczonej do zniszczenia VM.

Ten scenariusz bada pojedynczą falę prostych odpowiedzi PHP. Nie obejmuje długotrwałego ruchu, realnych aplikacji, baz danych, Cloudflare ani prawdziwego Microsoft Entra. Nawet sukces nie stanowi pełnego odbioru 300 stron opisanych powyżej. Scenariusz nie został jeszcze uruchomiony na VM.
