# Atomowe miejsca projektów i kont — 4 grudnia 2026

Gałąź rust-core, baza implementacji a87b3ed + kolejny commit limitów. Lokalny test poprawności PostgreSQL17.12 przez prywatny Unix socket, bez TCP. To nie jest test wydajności całej platformy, HDD lub 300 prawdziwych kont.

## Odtwarzanie

W jawnie jednorazowej bazie:

```sh
cd apps/backend
ZAWERTUN_DISPOSABLE_TEST_DB=true PG_HOST=/tmp/wlasny-cluster/socket \
 PG_PORT=5432 PG_USER=zawe PG_DATABASE=zawertun_runtime_store_test \
 node --import tsx --test test/projectCapacity.postgres.ts
```

Fixture tworzy wyłącznie losowy schemat, używa dwóch niezależnych pul i usuwa schemat po zakończeniu. W CI działa jako osobna pozycja istniejącej macierzy PostgreSQL. Fixture schoolEmail wymaga pozostałej testowej konfiguracji z CI i sprawdza istniejący przepływ auth, nie zmienia mechanizmu Entra.

## Wyniki

- 3/3 testy jednostkowe capacity, TypeScript check i integracja PostgreSQL17.12 1/1 przeszły (około258ms dla integracji w tym przebiegu; nie jest to RPS).
- 12 równoległych prób przez dwa poole → dokładnie2 rezerwacje przy limicie2 static; pozostałe odrzucone. Creating, stopped i suspended nadal zajmują miejsce. Limit total blokuje kolejny PHP.
- Zmniejszenie limitu poniżej liczby rekordów niczego nie usuwa; nowe tworzenie jest blokowane. Świeżo zmieniony max_projects z bazy jest respektowany. Konto disabled/banned nie tworzy; wygasły ban nie blokuje.
- Indywidualna alokacja dysku jest liczona i zapisywana w tej samej transakcji; brak dysku i powtórzony slug nie zostawiają dodatkowej rezerwacji.
- Fixture schoolEmail17.12 1/1 przeszło, w tym dwie rejestracje oczekujące na wspólny advisory lock kont (ten sam co Microsoft). Po zwolnieniu ostatniego miejsca odpowiedzi201/409, liczba kont wzrasta dokładnie o1. Argon2 i wysyłka poczty są poza transakcją.
- Backend146/146 testów i broker21/21 przeszły w lokalnym zbiorczym przebiegu; build i typecheck frontendu przeszły. Nowa wersja podlega pełnemu CI po publikacji.

## Konfiguracja i ograniczenia

Nowa instalacja: MAX_USERS300, MAX_PROJECTS1, MAX_TOTAL_PROJECTS300, MAX_STATIC_PROJECTS200, MAX_PHP_PROJECTS100, MAX_RUNNING30, PROJECT_STORAGE_MB500 i USER_STORAGE_MB500. Dotychczasowe jawne wartości środowiska i max_projects istniejących kont pozostają zachowane; nie zmniejszano żadnych obrazów. MiB i kwoty CPU zachowują dotychczasowe nazwy. Nie dodano drugiego zestawu sprzecznych aliasów.

Twardy budżet obrazów nadal wynosi120GiB. 300 ×500MiB to146,5GiB: bez odbioru większego fizycznego budżetu nie da się przyznać wszystkich300 pełnych kwot. Broker nadal odmawia alokacji ponad własny limit i rezerwę wolnego dysku. Nie podniesiono go ani nie zmieniono serwera.

Wnioski, zatwierdzanie i rezerwacja dodatkowych miejsc nie są jeszcze wdrożone. Endpoint capacity pokazuje miejsca logiczne, nie gwarancję fizycznej alokacji. Nie ma API zmiany runtime ani odtwarzania pojedynczego projektu omijającego ten helper; przyszłe takie ścieżki muszą użyć tego samego locka/rezerwacji. Zewnętrzny restore całej instalacji zachowuje istniejące rekordy również ponad nowymi limitami i wymaga osobnego maintenance/odbioru.
