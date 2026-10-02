# Potwierdzanie adresu e-mail

Backend obsługuje potwierdzanie adresu przez link ważny 24 godziny. W bazie przechowywany jest skrót tokenu, a konto blokowane jest przy logowaniu dopiero po włączeniu wymaganej weryfikacji. Dotychczasowe konta pozostają potwierdzone.

Jeśli Google nie udostępnia hasła aplikacji, użyj przygotowanego [Gmail Apps Script bridge](GMAIL_APPS_SCRIPT.md). Umożliwia wysyłkę z własnego Gmaila bez używania hasła konta. Konfiguracja SMTP poniżej jest alternatywą dla dostawcy SMTP, który udostępnia hasło aplikacyjne.

## Konfiguracja produkcyjna

W `/opt/zawertun-host/.env` ustaw wartości od dostawcy poczty:

```dotenv
EMAIL_VERIFICATION_REQUIRED=true
SMTP_HOST=smtp.provider.example
SMTP_PORT=587
SMTP_USER=twoj-login-smtp
SMTP_PASSWORD=haslo-lub-klucz-smtp
SMTP_FROM=noreply@zawertun.com
SMTP_FROM_NAME=Zawertun Host
```

Użyj nadawcy zweryfikowanego u dostawcy SMTP. Port 587 używa STARTTLS; port 465 używa TLS od początku połączenia. Jeśli dostawca nie wymaga uwierzytelnienia, pozostaw `SMTP_USER` i `SMTP_PASSWORD` puste. Nie wysyłaj danych SMTP w czacie i nie zapisuj ich w repozytorium.

Po zapisaniu `.env` uruchom backend ponownie:

```sh
cd /opt/zawertun-host
docker compose up -d --no-deps backend
docker compose logs --tail=80 backend
```

Wymagane ustawienie nie uruchomi się bez `SMTP_HOST` i `SMTP_FROM`. Błędy dostarczenia nie zapisują hasła ani linku potwierdzającego do logów. Użytkownik może ponowić wysłanie ze strony logowania, używając loginu/e-maila oraz hasła.

## Zachowanie

- Rejestracja wysyła link tylko gdy `EMAIL_VERIFICATION_REQUIRED=true`.
- Link prowadzi do `/verify-email?token=…`, działa raz i wygasa po 24 godzinach.
- Ponowne wysłanie jest ograniczone rate limiterem; odpowiedź nie ujawnia, czy konto istnieje.
- Istniejące konta są oznaczone jako zweryfikowane przy migracji.
- Przy `EMAIL_VERIFICATION_REQUIRED=false` dotychczasowa rejestracja i logowanie działają jak wcześniej.
