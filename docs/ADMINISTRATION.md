# Administracja ZSTI Host

Ta instrukcja dotyczy przygotowanej instalacji w `/opt/zawertun-host`. Przed wykonaniem poleceń na istniejącym serwerze wymagane są uzgodnione uprawnienia operatora i okno zmian. Bieżące blokery wydania znajdują się w `STATUS.md` i `AUDIT.md`.

## Dostęp administracyjny

Utwórz oddzielne lokalne konto operatora i skonfiguruj TOTP w interaktywnym terminalu.

```sh
cd /opt/zawertun-host
docker compose exec backend npm run create-admin
docker compose exec backend npm run setup-admin-totp -- nazwa_admina
```

Hasła i klucza TOTP nie umieszczaj w historii poleceń ani w zgłoszeniach. Zachowaj materiał odzyskiwania w zatwierdzonym magazynie. Ponowna konfiguracja TOTP wymienia klucz i odwołuje sesje tego administratora. Przetestuj wejście `/admin/emergency`, zanim włączysz szkolne logowanie. Administrator nie korzysta z resetu hasła ucznia przez e-mail.

Konta uczniów są automatycznie tworzone lub bezpiecznie wiązane podczas Entra OIDC. Konfigurację szkoły, grupy uczniów, sekretu i odbioru opisuje [instrukcja Microsoft](MICROSOFT_ENTRA.md). Nie łącz kont na podstawie samej zgodności adresu e-mail. Zachowaj parę `tid` i `oid`, lokalny UUID i wszystkie zależności projektów.

## Diagnostyka

```sh
cd /opt/zawertun-host
bash scripts/install-rhel9.sh --check
docker compose ps
systemctl status zawertun-storage zawertun-network-guard --no-pager
systemctl list-timers zawertun-health.timer zawertun-backup.timer
journalctl -u zawertun-storage -u zawertun-health.service --since today
getenforce
ausearch -m AVC,USER_AVC -ts recent
```

Stan zdrowia rozróżnia PostgreSQL, MariaDB, brokera plików i runtime. Nieudana próba zależności ma ograniczony czas, a równoległe odczyty współdzielą wynik. Sprawdź właściwe logi usługi i miejsce na dysku. SELinux pozostaje w trybie Enforcing. Dodawanie szerokich wyjątków albo wyłączenie polityki nie stanowi naprawy przyczyny odmowy.

Backend korzysta z ograniczonego gniazda runtime i nie otrzymuje Docker Socket. Broker runtime sprawdza szablony kontenerów, montowania, polecenia i budżet RAM. Przekroczenie budżetu oznacza odmowę uruchomienia. Domyślna rezerwa dla Linux i platformy wynosi 3072 MiB. Na maszynie 4 GiB pozostaje około 1 GiB na uruchomione środowiska użytkowników, SFTP, net2ftp i przyjęte budowanie pakietów. Dobór większego serwera lub limitów wymaga pomiaru rzeczywistego obciążenia.

## Reakcja na problemy

Przy braku miejsca wstrzymaj tworzenie nowych projektów i sprawdź aktywne obrazy, archiwa, warstwy Dockera, logi oraz kopie. Nie usuwaj obrazów ext4, nieprzejrzanych wolumenów ani danych baz w celu doraźnego odzyskania miejsca. Najpierw zabezpiecz kopię i ustal właściciela zasobu. Nowe archiwa mają budżet właściciela i usuwają najstarszy archiwalny obraz tylko tego samego konta; stare archiwa bez metadanych wymagają przeglądu operatora. Twarde rozdzielenie fizycznego miejsca MariaDB pozostaje blokadą wydania.

Przy problemie konta wyłącz je lub odwołaj jego sesje przez dostępne funkcje administracyjne. Blokada zatrzymuje projekty i dostęp plikowy tego użytkownika. Odblokowanie wymaga osobnego świadomego uruchomienia projektów. Nie wydawaj użytkownikowi uprawnień administratora w celu obejścia błędu dostępu.

Sekcja zgłoszeń nadużyć jest dostępna administratorowi. Zapisuj stan sprawy i notatkę, ograniczając dane osobowe do potrzebnego minimum. Dziennik audytu ma retencję 90 dni, rozpatrzone zgłoszenia 180 dni. Przed publicznym uruchomieniem operator ze szkołą zatwierdza zasady retencji, odpowiedzialność za dane uczniów, kontakt i dokumentację prawną.

## Kopie, aktualizacja i migracja

Wykonuj kopie z kontrolą sukcesu i okresowym odtworzeniem. Sam istniejący plik archiwum nie potwierdza działania kopii. Harmonogram lokalny należy uzupełnić zatwierdzonym, szyfrowanym repozytorium zewnętrznym. Zachowaj `ENCRYPTION_KEY` wraz z danymi, ponieważ jest wymagany do odszyfrowania haseł baz i TOTP.

- [Kopie i restic](BACKUPS.md)
- [Migracja i pełne odtworzenie](MIGRATION.md)
- [Aktualizacja i rollback](UPDATES.md)
- [AlmaLinux 9 i Rocky Linux 9](RHEL9.md)
- [Ubuntu Server — ścieżka w odbiorze, przed VM nieprodukcyjna](UBUNTU.md)
- [Cloudflare Tunnel](CLOUDFLARE_TUNNEL.md)

Nowa wersja nie jest automatycznie wdrażana przez CI. Przełączenie ruchu następuje po testach, kopii i zgodzie operatora. Zachowaj stare dyski i wyłączone źródło do zakończenia okresu obserwacji. Po dopuszczeniu zapisów na nowym hoście powrót do starej kopii wymaga zabezpieczenia i uzgodnienia nowych danych.
