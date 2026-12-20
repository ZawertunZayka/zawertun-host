# Oryginalny Net2FTP 1.4b na stanowisku testowym

**Nie włączać w produkcji.** Backend pozwala na `NET2FTP_ENABLED=true`
wyłącznie przy `ZAWERTUN_DISPOSABLE_STACK=true`. Nie ustawiaj tych flag
na serwerze szkoły. Domyślna konfiguracja nie rejestruje tras oddzielnej
sesji i nie tworzy tabeli dostępu. Formularz nie pobiera hasła szkolnego.

## Korzystanie

1. Właściciel uruchomionego projektu PHP w Dockerze wchodzi w **SFTP → Osobne logowanie do Net2FTP**. Wybiera nowe hasło projektu (12–128 znaków) i je powtarza. Operacja uruchamia klienta w granicach limitu środowisk. Samo logowanie nie uruchamia Dockera.
2. Otwiera link **Strona logowania Net2FTP**. Na osobnej stronie `/net2ftp?projekt=<slug>` wpisuje swoją nazwę użytkownika ZSTI Host i hasło projektu. Nie potrzebuje sesji Microsoft. Przy wejściu przez `/net2ftp` można podać `login/slug`. Sam login wystarcza, jeśli tylko jeden uruchomiony projekt właściciela ma ustawione hasło.
3. Sesja dotyczy wyłącznie tego projektu. Wygasa po 15 minutach. Kolejne logowanie, zmiana hasła lub **Wyłącz dostęp** unieważnia poprzednią sesję. **Wyloguj** kończy sesję klienta. Wyłączenie dostępu hasłem nie zatrzymuje kontenerów ani nie zmienia kluczy SSH.
4. Po zatrzymaniu Net2FTP uruchom klienta ponownie z panelu. Nowy zestaw kontenerów wymaga ponownego zalogowania. Po utracie hasła właściciel ustawia nowe w panelu. Pliki stron statycznych nadal obsługuje wbudowany menedżer.

## Izolacja

- `net2ftp_access` przechowuje hash Argon2id hasła, generację, licznik niepowodzeń, skrót losowej sesji oraz identyfikator uruchomienia kontenerów. Po pięciu nieudanych próbach projekt ma pięć minut przerwy. Obowiązuje także limit IP. Właściciel konfiguruje dostęp w uwierzytelnionej sesji panelu.
- Przeglądarka dostaje osobne cookie `__Host-zh-net2ftp` z Secure, HttpOnly i SameSite=Strict. Nie jest ono sesją panelu. Caddy sprawdza każdą nawigację klienta, metodę, adres projektu, nagłówki Fetch Metadata i pochodzenie POST. Backend ponownie sprawdza dostępność konta, wersję regulaminu, właściciela, stan i instancję projektu.
- Oryginalne moduły PHP i skórka Shinra korzystają z jednego izolowanego serwera SFTP projektu. Caddy usuwa cookies, Authorization i odpowiedzi Set-Cookie klienta. Bez uwierzytelnienia można pobrać wyłącznie dozwolone zasoby graficzne i statyczne dystrybucji. Brak pliku nie może uruchomić PHP.
- Formularz w ramce z nieprzezroczystym origin nie przesyła cookie Strict. W nowym widoku CSP blokuje bezpośrednią wysyłkę formularzy oraz skrypty generowane przez starszy klient. Dopuszczony jest tylko adapter `frame.js` ze skrótem SHA-256. Rodzic przyjmuje dane z konkretnej ramki i sprawdza dowód sesji. Adres i cel POST ustala wyłącznie rodzic. Nie dodano `allow-same-origin`. Starszy widok osadzony w panelu pozostaje osobnym eksperymentem.
- Widok testowy ogranicza operacje do listy, katalogów, przesyłania plików, edytora tekstowego, zmiany nazw i usuwania. Nie rozpakowuje archiwów i nie pozwala ustawiać zewnętrznego serwera. `prepare.php` poprawia przekazanie pliku do phpseclib i konwertuje polskie tłumaczenie do UTF-8. Oryginalne archiwum pozostaje niezmienione.

## Powtarzalny test lokalny

Na osobnym nieuprzywilejowanym koncie Linux przygotuj Node, PHP CLI z iconv, PostgreSQL
(`initdb`, `pg_ctl`), Python z AsyncSSH, Caddy 2, curl, unzip, OpenSSL i Chromium.
Test używa wyłącznie loopback i prywatnego katalogu w /tmp. Wymaga wolnych portów
2222, 19092, 19093 i 19443. Nie wczytuje produkcyjnego pliku .env.

```bash
npm ci --prefix apps/backend
npm ci --prefix apps/frontend
npm ci --prefix tests/browser
npm run build --prefix apps/frontend
ZAWERTUN_DISPOSABLE_STACK=true PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium tests/net2ftp-local/run.sh
```

Skrypt sprawdza sumę oryginalnego ZIP, uruchamia tymczasową bazę, Fastify,
Caddy z lokalnym TLS, wbudowany serwer PHP i serwer SFTP AsyncSSH. Funkcje
uruchamiania i inspekcji Dockera zastępuje testową instancją. Chromium lub Firefox z ustawioną zmienną `PLAYWRIGHT_FIREFOX_EXECUTABLE` sprawdza
osobne logowanie, izolację od panelu, przejście do katalogu, utworzenie
podkatalogu, dokładną zawartość przesłanego pliku, edycję polskiego tekstu
i wylogowanie. Osobny test PostgreSQL `net2ftpLogin` działa w CI.

Przed ewentualnym wdrożeniem wymagane są dalsze testy na osobnej VM z prawdziwym
brokerem Docker, dwiema sieciami na projekt, nginx, PHP-FPM i OpenSSH, w tym
równoległa praca dwóch projektów, awarie i limity zasobów. Sprawdź również
Safari, operacje na plikach binarnych, zmianę nazw i usuwanie.
Stary test `tests/browser/sandbox-cookie.mjs` nadal dokumentuje ograniczenie
standardowych formularzy w iframe. Testy lokalne nie zatwierdzają produkcji.
