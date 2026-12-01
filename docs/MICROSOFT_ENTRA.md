# Logowanie szkolne Microsoft Entra ID

ZSTI Host przyjmuje konta organizacji ZSTI Gliwice w domenie `zstigliwicepl.onmicrosoft.com`. Administrator szkoły musi zatwierdzić aplikację i zasady dostępu. Domyślne `AUTH_MODE=legacy` umożliwia kontrolowane przygotowanie istniejącej instalacji. Rejestracja publiczna jest zamknięta. Przełączenie na `microsoft` wykonaj po odbiorze na środowisku testowym.

## Rejestracja aplikacji

1. W Microsoft Entra admin center wybierz **App registrations → New registration**. Ustaw aplikację pojedynczej organizacji, przeznaczoną dla kont tego katalogu.
2. Dodaj platformę **Web** i dokładny adres zwrotny `https://host.zawertun.com/api/auth/microsoft/callback`. Dla staging zarejestruj oddzielną aplikację i adres w domenie staging.
3. Zanotuj Application ID i Directory ID. Domena szkolna służy kontroli nazwy konta, a identyfikator GUID katalogu służy kontroli wystawcy.
4. W **Token configuration** dodaj opcjonalne claimy ID tokena `acct` i `idp`. Aplikacja wymaga `acct=0`. Brak tej informacji blokuje logowanie.
5. Jeżeli dostęp ma obejmować wyłącznie uczniów, utwórz lub wybierz szkolną grupę bezpieczeństwa uczniów. Dodaj claim grup do ID tokena, najlepiej grup przypisanych aplikacji. Wpisz Object ID grupy do `MICROSOFT_ALLOWED_GROUP_ID`. Włącz wymaganie przypisania użytkownika/grupy w Enterprise application, jeśli szkolna licencja i polityka to umożliwiają.
6. Utwórz poświadczenie aplikacji. Backend obsługuje sekret klienta przechowywany po stronie serwera. Zaplanuj rotację i wygaśnięcie. Wartość sekretu zapisz w chronionym pliku.

Aplikacja żąda scope `openid profile`. Konfiguracja nie wymaga Microsoft Graph, uprawnień do poczty, plików, kontaktów ani danych dziennika. Domyślne uprawnienie Graph `User.Read` można usunąć, jeśli nie jest używane przez inną zatwierdzoną funkcję aplikacji. [Przepływ Authorization Code](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) · [Claimy opcjonalne](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference)

## Konfiguracja serwera

Identyfikatory podane do tej integracji są następujące.

```dotenv
MICROSOFT_CLIENT_ID=43e30b63-4e29-4cd2-90b0-ca56f17e03da
MICROSOFT_TENANT_ID=2d93c012-cdec-4bab-a93f-7c98950e043f
MICROSOFT_REDIRECT_URI=https://host.zawertun.com/api/auth/microsoft/callback
MICROSOFT_ALLOWED_DOMAIN=zstigliwicepl.onmicrosoft.com
MICROSOFT_ALLOWED_GROUP_ID=
MICROSOFT_CLIENT_SECRET=
MICROSOFT_CLIENT_SECRET_FILE=/run/zawertun-secrets/microsoft-client-secret
AUTH_MODE=microsoft
REGISTRATION_OPEN=false
ADMIN_TOTP_REQUIRED=true
```

Sprawdź identyfikatory w zatwierdzonej aplikacji szkolnej przed włączeniem. Nową wartość sekretu zapisz jako root w `data/platform-secrets/microsoft-client-secret` z prawami `0600`. Katalog ma prawa `0700` i jest montowany tylko do odczytu w backendzie jako `/run/zawertun-secrets`. Dopuszczalny jest również sekret w chronionym `.env` przez `MICROSOFT_CLIENT_SECRET`, przy pustym `MICROSOFT_CLIENT_SECRET_FILE`. Skonfiguruj dokładnie jedno źródło.

Sekret wcześniej przesłany w rozmowie wymaga unieważnienia i utworzenia nowego poświadczenia przed próbą z prawdziwym Entra. Nie zapisano go w repozytorium.

Backend sprawdza poprawność ustawień przy starcie. Po włączeniu szkolnego trybu wcześniejsze sesje z lokalnym hasłem wymagają ponownego logowania. Sesje Microsoft są ważne osiem godzin. Zmiana członkostwa grupy zostanie sprawdzona przy następnym logowaniu. Operator może natychmiast wyłączyć konto lub cofnąć lokalne sesje.

## Kontrole bezpieczeństwa

- Backend korzysta z Authorization Code, PKCE S256, losowych `state` i `nonce`. Próba ma dziesięciominutowy termin i jest jednorazowa. Osobny cookie `Secure`, `HttpOnly`, `SameSite=Lax` wiąże odpowiedź Microsoft z przeglądarką rozpoczynającą logowanie.
- Biblioteka OpenID Connect weryfikuje token oraz podpis RS256 z JWKS dostawcy. Obowiązuje konkretny issuer organizacji, audience aplikacji, termin ważności i nonce.
- Polityka aplikacji weryfikuje `tid`, `oid`, `ver`, członkostwo `acct=0`, szkolny UPN oraz dostawcę tożsamości. Konto gościa, obcej organizacji lub osobiste konto Microsoft zostanie odrzucone.
- Wymagana grupa musi występować w podpisanym tokenie. Brak claimu, brak grupy albo nadmiar grup wymagający odczytu z Graph blokuje wejście. Administrator może ograniczyć emitowane grupy do przypisanych aplikacji.
- Trwały klucz to para `tid` i `oid`. Zmiana nazwy lub adresu konta szkolnego nie tworzy drugiego lokalnego konta.
- Tokeny dostępu Microsoft i refresh tokeny nie są przechowywane. Aplikacja nie prosi o `offline_access`. Lokalna sesja używa własnego losowego tokenu, którego skrót jest przechowywany w bazie.

Opis znaczenia claimów i zasad ich sprawdzania znajduje się w dokumentacji Microsoft. [Claimy ID tokena](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) · [Walidacja tożsamości](https://learn.microsoft.com/en-us/entra/identity-platform/claims-validation)

## Zachowanie istniejących kont

Użytkownik wybiera **Połącz istniejące konto Zawertun Host**, wpisuje dotychczasowe dane panelu i przechodzi do Microsoft. Hasło szkolne wpisuje wyłącznie w witrynie Microsoft. Backend sprawdza ponownie lokalny hash hasła po zakończeniu OAuth, dzięki czemu zmiana hasła w trakcie próby unieważnia dowód powiązania.

Tożsamość Microsoft zostaje związana z istniejącym UUID użytkownika. Projekty, członkostwa, bazy i domeny pozostają przypisane do tego UUID. Powiązanie wymaga dostępu do obu kont. Aplikacja nie łączy kont na podstawie zgodności adresu e-mail. Tożsamość Microsoft może należeć do jednego konta lokalnego, a konto lokalne może mieć jedną tożsamość.

Przy pierwszym wejściu bez powiązania tworzy się nowe konto z rolą użytkownika, wymagające akceptacji regulaminu. Jego identyfikator techniczny poczty w bazie kończy się `.entra.invalid`, a panel pokazuje informację **Szkolne konto Microsoft**. Claim UPN nie jest traktowany jako dowód posiadania skrzynki. Jeśli użytkownik utworzył nowe konto przed powiązaniem starego, administrator powinien przeprowadzić kontrolowaną procedurę odzyskania. Panel blokuje automatyczne scalenie.

## Wejście awaryjne administratora

Adres panelu `/admin/emergency` obsługuje oddzielne lokalne konto administratora i TOTP. Wymaga hasła platformy i kodu z aplikacji uwierzytelniającej.

```sh
docker compose exec backend npm run create-admin
docker compose exec backend npm run setup-admin-totp -- nazwa_admina
```

Klucz TOTP jest wyświetlany wyłącznie w interaktywnym terminalu. Po zapisaniu w aplikacji uwierzytelniającej zabezpiecz materiał odzyskiwania zgodnie z polityką operatora. Ponowne uruchomienie konfiguracji TOTP wymienia klucz i unieważnia sesje administratora. Konta uczniów nie mogą korzystać z wejścia awaryjnego.

## Wariant ze szkolnym e-mailem

Wybierz ten wariant po uzgodnieniu ze szkołą i sprawdzeniu, że skrzynki odbierają wiadomości zewnętrzne.

```dotenv
AUTH_MODE=school_email
REGISTRATION_OPEN=true
ADMIN_TOTP_REQUIRED=true
SMTP_HOST=adres-zatwierdzonego-serwera
SMTP_PORT=587
SMTP_FROM=zatwierdzony-nadawca
SMTP_USER=
SMTP_PASSWORD=
```

Skonfiguruj dane uwierzytelniające zatwierdzonego transportu SMTP lub istniejący Gmail bridge. Start w tym trybie wymaga skonfigurowanej poczty. Rejestracja przyjmuje wyłącznie dokładną domenę szkolną. Nowe konto musi potwierdzić jednorazowy link. Dotychczasowe oznaczenie `email_verified` wymaga ponownego potwierdzenia szkolnej skrzynki przed uzyskaniem dostępu w nowym trybie.

Użytkownik ustala osobne hasło ZSTI Host. Formularz nie pobiera hasła do Microsoft. Wariant potwierdzania poczty ogranicza dostęp do posiadaczy szkolnej skrzynki. Selekcja grupy uczniów jest dostępna w trybie Entra.

## Odbiór i przełączenie

1. Uruchom testy jednostkowe oraz integracyjne z PostgreSQL. CI obejmuje walidację podpisanych tokenów i transakcyjne tworzenie/powiązanie kont.
2. W oddzielnym środowisku sprawdź rzeczywiste konto ucznia, konto gościa, nauczyciela poza dopuszczoną grupą, odrzucenie obcego tenanta i odmowę zgody.
3. Sprawdź wejście awaryjne w czasie niedostępności dostawcy, zachowanie istniejącego projektu po powiązaniu oraz wyłączenie konta z aktywną sesją.
4. Potwierdź dokładny redirect URI, reguły Cloudflare i działanie cookie w przeglądarce przy HTTPS.
5. Zapisz wyniki, wykonaj kopię i dopiero wtedy przełącz `AUTH_MODE` w zatwierdzonym oknie serwisowym. To repozytorium nie włącza automatycznie nowego logowania na istniejącym serwerze.

Przy cofnięciu do poprzedniego trybu zachowaj bazę i wszystkie wpisy `microsoft_identities`. Nowe konta Microsoft nie mają hasła lokalnego. Ponowne włączenie Entra pozwala im wrócić do tej samej tożsamości.
