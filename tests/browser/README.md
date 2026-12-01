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

Wyniki i zrzuty ekranów trafiają do ignorowanego katalogu `test-results/`. Przed publikacją potrzebne są oddzielne testy pełnego stosu i zatwierdzonego szkolnego dostawcy tożsamości.
