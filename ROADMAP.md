# Plan wydania ZSTI Host v1.0

## P0 — stabilne MVP i granice uprawnień

- [x] Kopia Git i gałąź production-ready.
- [x] Błąd remount, generowanie sekretów i domyślny runtime PHP.
- [x] Rezerwacja dysku, quota aktywnych obrazów i odzyskiwanie nieudanego tworzenia.
- [x] Implementacja szkolnego Entra OIDC oraz wiązania istniejących kont.
- [x] Testy podpisów, claimów, jednorazowego callback i transakcji PostgreSQL.
- [ ] Odbiór rzeczywistego Entra po wymianie ujawnionego sekretu i zatwierdzeniu aplikacji przez szkołę.
- [ ] Ograniczony runtime z usunięciem Docker Socket z backendu.
- [ ] Test izolacji dwóch użytkowników, dysku pełnego i ruchu do infrastruktury.
- [ ] Rozwiązanie wspólnej kwoty fizycznej MariaDB.

## P1 — operacje na AlmaLinux 9 i Rocky Linux 9

- [ ] Odbiór instalatora DNF, Docker Compose V2 i SELinux Enforcing w VM.
- [ ] Próba montowań przed kontenerami i odtworzenia po reboot.
- [ ] Odbiór firewalld i cgroups v2.
- [ ] Próba przeniesienia dumpów, obrazów projektów, kluczy SFTP i sekretów na czysty host.
- [ ] Próba backup/restore i cofnięcia aktualizacji.
- [x] Podstawowy CI, build frontend/backend i npm audit.
- [x] Wymuszony szkolny e-mail jako alternatywa oraz administrator TOTP.
- [ ] Test przeglądarkowy prawdziwego Microsoft, powiadomień i wylogowania.

## P2 — kompletność serwisu

- [ ] Weryfikacja i TLS własnych domen.
- [ ] Zgłoszenia nadużyć bez konta, obsługa przez administratora.
- [ ] Publiczna strona stanu usług.
- [ ] Limity miejsca wiadomości, załączników i sygnalizacji.
- [ ] Przegląd regulaminu, podstaw przetwarzania danych uczniów i retencji przez operatora i prawnika.
- [ ] Testy obciążenia i częściowego braku usług na rzeczywistej infrastrukturze.
- [ ] Pełne scenariusze terminal, SFTP/net2ftp, MariaDB/phpMyAdmin, bot i współpraca.

## P3 — utrzymanie

- [x] Usunięcie identycznych kopii kodu przy zachowaniu unikalnej historii.
- [ ] Dalszy podział starszych, zagęszczonych komponentów.
- [ ] Obrazy po digestach, skanowanie obrazów i zweryfikowany proces odświeżania.
- [ ] Uzgodnione progi monitoringu i dobór limitu równoczesnych projektów do pamięci serwera.

Każde pole wymaga wyniku sprawdzenia. Odbiór nowego hosta i przełączenie istniejącego ruchu wymagają odrębnej autoryzacji operatora.
