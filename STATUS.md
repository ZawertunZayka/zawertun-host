# Bieżący stan ZSTI Host

Stan prac na 1 grudnia 2026, gałąź `production-ready`.

## Wykonane i sprawdzone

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
- Bieżące testy backendu obejmują 130 pozytywnie zakończonych przypadków.
- Osobne testy na tymczasowym PostgreSQL 17 sprawdziły reset hasła/TOTP, przepływ Entra/powiązania i wariant szkolnej poczty.
- TypeScript backendu i frontendu oraz produkcyjny build Vite przeszły.
- Production dependency audit npm dla obu aplikacji zwrócił 0 po aktualizacji locków.

## W toku

Instalator Alma/Rocky, polityka SELinux i test VM, izolowany runtime Docker, odtwarzanie migracji, dodatkowe limity i komplet dokumentacji wydania.

## Granice bieżących wyników

Nowe logowanie pozostaje wyłączone w domyślnej konfiguracji. Nie wykonano logowania przez rzeczywisty tenant szkoły, ponieważ wymagane są zatwierdzenie administratora, konfiguracja claimów/grupy i nowy sekret aplikacji. Wartość sekretu przesłana w rozmowie wymaga wymiany i nie została zapisana w repozytorium.

Testowy PostgreSQL działał w tymczasowym katalogu i na prywatnym Unix-sokecie. Testy OIDC używały tymczasowych kluczy RSA i kontrolowanego dostawcy. Wyniki poprzednich wdrożeń zachowano w `docs/history/STATUS-before-production-ready.md`.

Projekt wymaga dalszego odbioru P0 i P1 z `ROADMAP.md` przed publicznym uruchomieniem.
