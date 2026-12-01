# Bieżący stan ZSTI Host

Stan prac na 1 grudnia 2026, gałąź `production-ready`.

## Wykonane i sprawdzone lokalnie

- Zapisano i zweryfikowano kopię pełnej historii Git przed zmianami.
- Naprawiono remount brokera, rozdzielono archiwa i aktywny budżet dysku, dodano rezerwację bloków.
- Dodano cleanup nieudanego tworzenia projektów i odzyskiwanie po ponownym starcie backendu.
- Ujednolicono limity i przywrócono podział quota między projektami.
- Generator konfiguracji tworzy komplet podstawowych sekretów w pliku 0600.
- Nowe PHP korzysta z zaimplementowanego runtime Docker.
- Dodano odzyskiwanie lokalnego hasła, odwołanie sesji i TOTP administratora.
- Dodano Entra OIDC z PKCE S256, state, nonce, weryfikacją podpisu RS256, issuer, audience, terminu, tid, oid, acct, UPN i opcjonalnej grupy.
- Dodano jednorazowe powiązanie istniejącego konta z tożsamością Microsoft.
- Dodano alternatywę szkolnego e-maila z obowiązkowym potwierdzeniem.
- Bieżący zestaw backendu obejmuje 135 pozytywnie zakończonych przypadków. Testy runtime brokera obejmują kolejnych 20 przypadków, a testy Python storage/migracji 47 przypadków.
- Osobne testy na tymczasowym PostgreSQL 17 sprawdziły reset hasła/TOTP, przepływ Entra/powiązania i wariant szkolnej poczty. Rozszerzony zestaw siedmiu fixture PostgreSQL oczekuje na powtórzenie w VM po ostatnich zmianach.
- TypeScript backendu i frontendu oraz produkcyjny build Vite przeszły.
- Production dependency audit npm dla obu aplikacji zwrócił 0 po aktualizacji locków.
- Testy przeglądarkowe fixture zakończyły 14 scenariuszy, a osobny Chromium potwierdził zachowanie cookie w sandbox iframe. To właśnie wykazało, że obecny Net2FTP nie ma bezpiecznego przepływu sesji; funkcja jest więc domyślnie i produkcyjnie zablokowana.
- Terminal projektu jest uruchamiany jako UID/GID 1000, bez dodatkowych capabilities kontenera projektu. Instalacja pakietów pozostaje wyłącznie w ograniczonym builderze.
- Archiwa nowych usuniętych projektów mają właściciela i osobny budżet konta; przekroczenie usuwa najstarszy archiwalny obraz tylko tego samego właściciela. Stare archiwa bez metadanych nie są automatycznie przypisywane ani usuwane.

## Próba AlmaLinux 9

- Na jednorazowej VM AlmaLinux 9.9 potwierdzono SELinux Enforcing, cgroups v2, podpisany Docker Compose 2.40.3, politykę SELinux, firewalld/nftables i uruchomienie siedmiu usług Compose ze zdrowym PostgreSQL, MariaDB, runtime i backendem.
- Test obrazu Net2FTP/SFTP potwierdził chroot, odrzucenie złego klucza, zapis pliku, read-only rootfs i brak zdarzeń OOM. Nie oznacza to dopuszczenia webowego Net2FTP.
- Pełny roundtrip v6 zakończył się powodzeniem. Zachował trzy projekty dwóch właścicieli, UUID, pliki, domeny, granty PostgreSQL/MariaDB, stan Entra, sekret plikowy i dwa niezależne zestawy kluczy SFTP; obcy klucz został odrzucony. Potwierdził też wznowienie po przerwanym `fsfreeze`, odmowę kopii bez rezerwy dysku, pełną kopię dzienną i odtworzenie na pustym celu.
- Wcześniejsze przebiegi ujawniły i doprowadziły do naprawy: błędnej nazwy volume kluczy, braku portu na bridge `Internal=true`, rekursji fixture `fsfreeze`, pseudobazy ext4 `#mysql50#lost+found` w dumpie MariaDB oraz zbyt wąskiej walidacji nowych markerów archiwum. Po poprawkach końcowy przebieg przeszedł na SELinux Enforcing.
- Ostatni pełny test integracyjny w tej VM przeszedł 25 проверок двух пользовательских аккаунтов. Загрузка/выгрузка 20 MiB достигла 338 MiB пика при лимите backend 384 MiB; контейнер не перезапускался. Отдельная параллельная проверка шести входов с Argon2 и загрузки файла также прошла без OOM и перезапуска.
- Исправление MariaDB backup/restore теперь экспортирует только tenant-схемы и повторно создаёт ограниченные учётные записи из зашифрованных записей PostgreSQL. Его TypeScript и unit-проверки проходят, но полный roundtrip после этого изменения ещё нужно повторить.

## W toku

Siedem fixture PostgreSQL, pełny roundtrip po ostatniej zmianie backup/restore MariaDB, restart VM po bieżącej rewizji, test prawdziwego UI oraz osobny odbiór Rocky Linux 9. Po ich zakończeniu trzeba wykonać skan obrazów i uzgodnić rozwiązanie twardej kwoty współdzielonej MariaDB.

## Granice bieżących wyników

Nowe logowanie pozostaje wyłączone w domyślnej konfiguracji. Nie wykonano logowania przez rzeczywisty tenant szkoły, ponieważ wymagane są zatwierdzenie administratora, konfiguracja claimów/grupy i nowy sekret aplikacji. Wartość sekretu przesłana w rozmowie wymaga wymiany i nie została zapisana w repozytorium.

Testowy PostgreSQL działał w tymczasowym katalogu i na prywatnym Unix-sokecie. Testy OIDC używały tymczasowych kluczy RSA i kontrolowanego dostawcy. Wyniki poprzednich wdrożeń zachowano w `docs/history/STATUS-before-production-ready.md`.

Nie sprawdzono jeszcze rzeczywistego adresu klienta i anty-spoofingu przez Cloudflare Tunnel. Nie zmieniano DNS, Tunnel ani serwera produkcyjnego. Konto utworzone wyłącznie przez Entra nie ma jeszcze samoobsługowego usunięcia z ponownym uwierzytelnieniem Microsoft; do czasu wdrożenia wymaga audytowanej obsługi administracyjnej.

Projekt nie jest jeszcze gotowy do publicznego uruchomienia i wymaga dalszego odbioru P0/P1 z `ROADMAP.md`.
