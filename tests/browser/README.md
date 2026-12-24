# Testy interfejsu w przeglądarce

Ten zestaw uruchamia rzeczywisty frontend Vite i Chromium. Odpowiedzi API oraz docelowa strona Microsoft są kontrolowanymi fixture testowymi Playwright. Sprawdza zachowanie interfejsu i układ na komputerze oraz telefonie. Nie potwierdza logowania w rzeczywistym Entra ID, wysyłki poczty ani integracji z uruchomionym backendem. Nie używa szkolnego hasła ani sekretów aplikacji.

Przygotowanie od katalogu głównego repozytorium wymaga Node.js 22 i zależności frontendu.

```sh
npm ci --prefix apps/frontend
npm ci --prefix tests/browser
cd tests/browser
npx playwright install --with-deps chromium
npm test
```

Runner uruchamia własny Vite na `127.0.0.1:4179` i zatrzymuje go po teście. Zajęty port powoduje błąd. Można wybrać inny wolny port przez `ZSTI_BROWSER_PORT`. Jeśli Chromium jest już zainstalowany w systemie, można pominąć pobieranie przeglądarki i uruchomić zestaw przez `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm test`.

Wszystkie żądania `/api/` otrzymują lokalne odpowiedzi testowe. Inne ścieżki API zwracają 404. Samodzielne uruchomienie `smoke.mjs` również wymaga adresu HTTP na `127.0.0.1`. Zestaw nie powinien być kierowany na wdrożenie produkcyjne.

Scenariusze obejmują szkolne logowanie bez pola hasła, bezpieczną docelową domenę OAuth, świadome łączenie starego konta, awaryjne logowanie administratora z TOTP, zmianę motywu, brak poziomego przewijania przy szerokości 390 px, publiczne strony podczas awarii ustawień logowania, błędy i zapis zgłoszenia nadużycia, niedostępną usługę na stronie statusu, alternatywną rejestrację szkolnym e-mailem oraz formularz odzyskania hasła.

Scenariusz zalogowanego ucznia sprawdza dostęp do pomocy, brak komunikatora i połączeń w nawigacji, brak żądań do starego API komunikatora oraz zachowanie po otwarciu dawnej ścieżki `/messages`.

Zestaw sprawdza także, że skrypt pozostawiony pod dawnym adresem service workera wyrejestrowuje się po aktywacji. Nowy panel nie rejestruje go ponownie.

Scenariusz Net2FTP odrzuca zewnętrzny adres iframe i sprawdza, że poprawna ścieżka pozostaje w origin aktualnego panelu z zachowaniem sandboxa. Zawartość tej ramki w tym zestawie jest fixture testowym.

Scenariusz WordPress sprawdza widoczność szablonu wyłącznie w projektach PHP po włączeniu funkcji, próg wolnego miejsca i liczby plików, wymagany adres e-mail, walidację danych administratora oraz usunięcie danych logowania przy przełączeniu na podstawowy szablon. Nie instaluje samego WordPressa.

Wyniki i zrzuty ekranów trafiają do ignorowanego katalogu `test-results/`. Przed publikacją potrzebne są oddzielne testy pełnego stosu i zatwierdzonego szkolnego dostawcy tożsamości.

## Próba przeglądarkowa z rzeczywistym stosem w VM

`npm run test:real` jest oddzielnym zestawem bez zastępowania odpowiedzi API. Wymaga jednorazowej maszyny testowej i prywatnego `credentials.json` utworzonego przez `tests/integration.mjs`. Najpierw wykonaj migracyjny roundtrip na pustej bazie, potem integracje i dopiero tę próbę. Odbierz panel VM na `https://localhost:8443`, przykładowo przez tunel SSH do tej VM. Pozostaw Cloudflare wyłączony. Nigdy nie kieruj tego zestawu na dane użytkowników.

Skopiowany lokalnie plik fixture musi mieć tryb `0600`. Zestaw dopuszcza wyłącznie losowe konta `testa_*`, sprawdza właściciela projektu przed zapisami i blokuje zewnętrzne żądania przeglądarki. Używa rzeczywistego formularza logowania, Monaco, WebSocket terminala i wsparcia. Potwierdza bezpieczne wyłączenie net2ftp przy zachowaniu SFTP. Tworzy wyłącznie nowy plik testowy, który usuwa na końcu. Wiadomość pomocy pozostaje w jednorazowej bazie.

```sh
ZAWERTUN_DISPOSABLE_STACK=true \
ZSTI_REAL_STACK_CREDENTIALS=/prywatny/katalog/credentials.json \
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium npm run test:real
```

Sam skrypt nie uruchamia VM ani przekierowania portów. Wynik należy zapisać osobno od zestawu fixture, w `test-results/real-stack/results.json`. Wykonanie wymaga gotowego stosu i nie wynika z powodzenia `npm test`.

## Odtworzenie blokady cookie w sandboxie

`npm run test:sandbox-cookie` uruchamia jednorazowy lokalny serwer HTTPS i Chromium. Pokazuje, że początkowe wejście do ramki ma cookie Strict, a formularz z opaque origin nie przesyła tego cookie i wysyła `Origin: null`. Test korzysta wyłącznie z własnego, przykładowego cookie. Wymaga programu `openssl`, tworzy tymczasowy certyfikat, zatrzymuje serwer i usuwa klucz po zakończeniu. Wynik trafia do `test-results/sandbox-cookie.json`. To uzasadnienie obecnej bramki wydania, a nie odbiór logowania net2ftp.

## Design system regression

`design-system.mjs` runs after existing scenarios in npm test. It uses only local
API fixtures and produces test-results/design screenshots. It verifies both
themes at1440px/390px, primary contrast, live-shaped shared quota/capacity, PHP
selection, global total limits, request routing, retries and native keyboard
disclosure. It neither contacts Microsoft nor proves real hosting capacity.

The Apple-inspired workspace adds keyboard-accessible desktop shortcuts at
1440/1100 px and hides the rail on mobile. The design fixture checks navigation,
opening/closing the full mobile drawer with Enter/Space, and local Doto loading
with Polish text. Desktop/mobile screenshots include both themes. These tests
use controlled API data; screenshots are not production account/resource data.
