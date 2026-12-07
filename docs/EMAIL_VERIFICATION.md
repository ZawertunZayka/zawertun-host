# Potwierdzanie szkolnego e-maila

Szkolne logowanie Microsoft Entra jest opisane w [konfiguracji Entra](MICROSOFT_ENTRA.md). Potwierdzenie szkolnej skrzynki służy jako alternatywa po uzgodnieniu ze szkołą i sprawdzeniu odbierania zewnętrznych wiadomości.

Ustaw `AUTH_MODE=school_email`, skonfiguruj SMTP albo Gmail bridge, a następnie ustaw `REGISTRATION_OPEN=true`. Domena rejestracji musi być dokładnie `zstigliwicepl.onmicrosoft.com`. Backend wymusza potwierdzenie bez dodatkowej flagi. Link działa raz i wygasa po 24 godzinach. Ponowne wysłanie wymaga hasła ZSTI Host i jest ograniczone liczbą żądań.

Istniejące konta szkolne wymagają świeżego potwierdzenia skrzynki w tym trybie. Na stronie logowania wybierz ponowne wysłanie linku. Konta spoza szkolnej domeny zachowują dane na czas uzgodnionej migracji, a dostęp szkolny wymaga powiązania z Entra lub rozpatrzenia sprawy przez administratora.

Port SMTP 587 używa STARTTLS, a port 465 używa TLS od początku. Wymagana wersja TLS wynosi co najmniej 1.2. Transport poczty wymaga `SMTP_HOST`, `SMTP_FROM` oraz spójnej pary `SMTP_USER` i `SMTP_PASSWORD`. Konfiguracja powinna korzystać z zatwierdzonego nadawcy.

Odzyskiwanie lokalnego hasła wysyła trzydziestominutowy, jednorazowy link. Zmiana hasła unieważnia sesje. W trybie Microsoft odzyskiwanie szkolnego hasła odbywa się w usługach szkoły i Microsoft. Administrator korzysta z oddzielnego wejścia awaryjnego i TOTP.
