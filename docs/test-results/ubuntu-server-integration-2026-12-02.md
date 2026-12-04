# Integracja na Ubuntu Server

Data: 2 grudnia 2026 15:44 UTC  
Środowisko: izolowany stos testowy na serwerze Ubuntu 26.04.1 LTS; bez Cloudflare Tunnel i zmian DNS.  
Wynik: 25/25 scenariuszy zaliczonych. Szczyt pamięci backendu podczas transferu 20 MiB: 284 MiB.

- PASS — zdrowie backendu, PostgreSQL, MariaDB, runtime i storage.
- PASS — dwa konta fixture otrzymują bezpieczne sesje; rejestracja publiczna pozostaje zamknięta.
- PASS — odrzucanie żądań anonimowych i mutacji z obcej domeny.
- PASS — uprawnienia administratora i wspólne poświadczenia bazy wymagają roli administratora.
- PASS — osobne konto może utworzyć hosting PHP albo statyczny.
- PASS — użytkownicy nie mogą czytać cudzych plików, logów, baz danych, SFTP ani zarządzać cudzym projektem.
- PASS — nieprawidłowe i powielone subdomeny są odrzucane.
- PASS — bezwzględne ścieżki i traversal są odrzucane.
- PASS — zapis, odczyt, zmiana nazwy, usuwanie i binarny transfer plików.
- PASS — przesłanie i pobranie 20 MiB zachowuje treść; przeciążony upload równoległy zwraca 503; zwykłe żądania zachowują niższy limit; szczyt backendu 284 MiB.
- PASS — UID kontenera, read-only rootfs, capabilities oraz limity RAM, CPU i PID.
- PASS — sieci dwóch projektów są odizolowane; API platformy i PostgreSQL nie są osiągalne z projektów.
- PASS — menedżer plików odrzuca symlink poza projektem.
- PASS — routing Host wykonuje projekt PHP.
- PASS — zatrzymywanie, uruchamianie, restart i odczyt logów projektu.
- PASS — MariaDB dopuszcza DDL/DML tylko we własnej bazie, odrzuca obce schematy, tabele systemowe i globalne tworzenie baz.
- PASS — strona logowania phpMyAdmin jest dostępna.
- PASS — terminal sprawdza właściciela i Origin; ma zapis do projektu, read-only rootfs i nie ma Docker Socket.
- PASS — SFTP uwierzytelnia kluczem projektu i odrzuca wyjście z chroot.
- PASS — quota ext4 odrzuca zapis ponad przydzielony rozmiar.
- PASS — kontener projektu nie może połączyć się z SSH hosta przez gateway bridge.
- PASS — usuwanie konta wymaga dokładnego potwierdzenia nazwy.
- PASS — usuwanie konta wymaga poprawnego hasła.
- PASS — usunięcie konta odwołuje sesje oraz usuwa należące do niego projekty i bazy.

Po teście usunięto konta fixture, kontenery projektów, sieci, loop-mounty, obrazy dysków i wolumeny testowego Compose. Usunięto również tymczasowe katalogi zawierające hasła testowe. Nie wykonano testu logowania przez rzeczywisty tenant Microsoft ani testu Cloudflare Tunnel.
