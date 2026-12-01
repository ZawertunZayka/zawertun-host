# Plan wydania ZSTI Host v1.0

## P0 — stabilne MVP i granice uprawnień

- [x] Kopia Git i gałąź production-ready.
- [x] Błąd remount, generowanie sekretów i domyślny runtime PHP.
- [x] Rezerwacja dysku, quota aktywnych obrazów i odzyskiwanie nieudanego tworzenia.
- [x] Implementacja szkolnego Entra OIDC oraz wiązania istniejących kont.
- [x] Testy podpisów, claimów, jednorazowego callback i transakcji PostgreSQL.
- [ ] Odbiór rzeczywistego Entra po wymianie ujawnionego sekretu i zatwierdzeniu aplikacji przez szkołę.
- [x] Ograniczony runtime z usunięciem Docker Socket z backendu i testami protokołu.
- [ ] Odbiór brokera z rzeczywistym Dockerem i SELinux w pełnym stosie.
- [ ] Test izolacji dwóch użytkowników, dysku pełnego i ruchu do infrastruktury.
- [ ] Rozwiązanie wspólnej kwoty fizycznej MariaDB.
- [x] Budżet archiwów na właściciela, odporny na wielokrotne tworzenie i usuwanie projektów.
- [ ] Bezpieczne uwierzytelnianie i CSRF net2ftp w odizolowanym iframe. Do odbioru funkcja jest wyłączona.

## P1 — operacje na AlmaLinux 9 i Rocky Linux 9

- [x] Odbiór etapów prepare/start/check instalatora DNF, Docker Compose V2 i SELinux Enforcing na AlmaLinux 9.
- [ ] Pełny odbiór instalatora i reboot recovery na Rocky Linux 9.
- [ ] Próba montowań przed kontenerami i odtworzenia po reboot.
- [ ] Odbiór firewalld i cgroups v2.
- [x] Próba przeniesienia dumpów, obrazów projektów, kluczy SFTP i sekretów na czysty cel w AlmaLinux VM.
- [x] Pełny backup/restore na czystym celu w jednorazowej VM AlmaLinux.
- [ ] Test rollback aktualizacji na obu dystrybucjach.
- [x] Podstawowy CI, build frontend/backend i npm audit.
- [x] Wymuszony szkolny e-mail jako alternatywa oraz administrator TOTP.
- [ ] Test przeglądarkowy prawdziwego Microsoft, powiadomień i wylogowania.
- [ ] Świeży re-auth Entra dla samoobsługowego usunięcia konta szkolnego.
- [ ] Test adresu klienta i anty-spoofingu limitów przez Cloudflare Tunnel i Caddy.

## P2 — kompletność serwisu

- [ ] Weryfikacja i TLS własnych domen.
- [x] Zgłoszenia nadużyć bez konta, obsługa przez administratora i test kontroli ról.
- [x] Publiczna strona stanu usług i ograniczony czas prób zależności.
- [x] Usunięcie czatu, połączeń i push na żądanie operatora, z zachowaniem historii w istniejących bazach.
- [x] Zachowana pomoc z serwerowym limitem miejsca i liczby wiadomości.
- [ ] Przegląd regulaminu, podstaw przetwarzania danych uczniów i retencji przez operatora i prawnika.
- [ ] Testy obciążenia i częściowego braku usług na rzeczywistej infrastrukturze.
- [ ] Pełne scenariusze terminal i natywnego SFTP, MariaDB/phpMyAdmin, bot i współpraca. Webowy Net2FTP pozostaje osobno zablokowany do odbioru jego nowej granicy uwierzytelniania.

## P3 — utrzymanie

- [x] Usunięcie identycznych kopii kodu przy zachowaniu unikalnej historii.
- [ ] Dalszy podział starszych, zagęszczonych komponentów.
- [x] Bazowe obrazy aplikacji i usług przypięte do digestów.
- [ ] Skanowanie obrazów, wersjonowanie pakietów i zweryfikowany proces odświeżania.
- [ ] Uzgodnione progi monitoringu i dobór limitu równoczesnych projektów do pamięci serwera.

Każde pole wymaga wyniku sprawdzenia. Odbiór nowego hosta i przełączenie istniejącego ruchu wymagają odrębnej autoryzacji operatora.
