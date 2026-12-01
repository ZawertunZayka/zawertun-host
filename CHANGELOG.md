# Historia zmian

## Przygotowanie 1.0 — gałąź production-ready, 1 grudnia 2026

### Logowanie szkolne

- Dodano Microsoft Entra ID OIDC z Authorization Code, PKCE S256, state i nonce.
- Dodano sprawdzanie podpisu, issuer, audience, terminu ważności, szkolnego tenanta, członkostwa i opcjonalnej grupy.
- Tożsamość tid/oid tworzy konto użytkownika lub wiąże istniejące konto po potwierdzeniu lokalnego hasła.
- Zamknięto publiczną rejestrację. Alternatywny tryb przyjmuje wyłącznie szkolne skrzynki i wymaga potwierdzenia.
- Dodano osobny awaryjny login administratora z TOTP, odzyskiwanie lokalnego hasła i odwoływanie sesji.

### Zmiana zakresu na żądanie operatora

- Usunięto czat prywatny i grupowy, połączenia audio, sygnalizację, Web Push, nawigację oraz powiązane zależności.
- Zachowano pomoc techniczną. Historyczne dane czatu pozostają w istniejących bazach bez aktywnego API. Nowa instalacja nie tworzy tabel czatu.
- Dodano test zachowania historycznych danych i braku wycofanych endpointów.

### Stabilność

- Naprawiono ponowne montowanie obrazów.
- Dodano rollback tworzenia projektów i wznowienie usuwania niekompletnego środowiska po restarcie.
- Nowe projekty PHP używają zaimplementowanych kontenerów.
- Uzgodniono podział quota oraz rozdzielono aktywne obrazy i archiwa.
- Nowe obrazy rezerwują miejsce fizyczne.
- Uzupełniono generator sekretów i walidację limitów.

### Bezpieczeństwo i interfejs

- Wydzielono broker Docker z pełną walidacją szablonów, ograniczoną kolejką i kontrolą wolnej pamięci.
- Dodano limity uploadów przed parsowaniem, timeout odbioru i ograniczony monitoring częściowych awarii.
- Dodano publiczny status, zgłoszenia nadużyć i ich panel administracyjny oraz szkic informacji o prywatności do weryfikacji prawnej.
- Ujednolicono polskie komunikaty błędów i prezentację quota.
- Ograniczono równoległe operacje Argon2 bez osłabiania istniejących hashy.
- Rozdzielono odczyt plików na UTF-8 i base64, unikając dwóch dużych kopii. Edytor obsługuje do 2 MiB, transfer binarny do 20 MiB. Klient API używa `format=base64` do pobierania.
- Pomiary w AlmaLinux VM wykazały, że backend 256 MiB nie mieści jednoczesnego zapisu/odczytu 20 MiB. Limit podniesiono do 384 MiB; pełny scenariusz przeszedł przy szczycie 338 MiB bez restartu lub OOM.
- Naprawiono nazwy wolumenów kluczy SFTP i dodano kontrolę historycznych współdzielonych montowań przed migracją.
- Terminal projektu działa jako UID/GID 1000, a kontener projektu nie otrzymuje dodatkowych capabilities.
- Dodano budżet archiwów na właściciela i bezpieczne usuwanie wyłącznie jego najstarszych archiwów; stare markery bez właściciela pozostają do przeglądu.
- Brak publikowanego portu SFTP nie zapisuje już `NaN`. Próba Alma wykazała ograniczenie sieci `Internal=true`; dedykowany bridge zachowuje loopback bind, wyłączone ICC i filtr nft. Pełny roundtrip Alma zakończył się powodzeniem.
- Kopia MariaDB eksportuje tylko schematy projektów, omijając systemową schemę `mysql`, aby nie nadpisać haseł i healthcheck na celu. Przy odtworzeniu tenant-użytkownicy otrzymują poprzednie sekrety z zaszyfrowanych rekordów PostgreSQL, ograniczone granty i limity połączeń/zapytań. Pełny roundtrip po tej zmianie jest jeszcze do wykonania.
- Net2ftp pozostaje wyłączone w konfiguracji produkcyjnej do odbioru izolowanych sesji i CSRF. Nie osłabiono sandbox. Menedżer plików i natywne SFTP pozostają dostępne.
- Dodano powtarzalne scenariusze przeglądarkowe, obejmujące także zachowaną pomoc i usunięty komunikator.

### Utrzymanie

- Dodano CI i testy PostgreSQL dla logowania, wsparcia, wycofanych funkcji i zgłoszeń nadużyć.
- Zaktualizowano zależności backendu, Monaco i DOMPurify.
- Dodano opcję restic, dłuższą retencję lokalną i narzędzia migracji Alma/Rocky.
- Usunięto 37 identycznych kopii źródeł z backups, zachowując historię i unikalne snapshoty.
- Zachowano wcześniejszy STATUS jako dokument historyczny.

Status wydania i ograniczenia są śledzone w STATUS oraz ROADMAP.
