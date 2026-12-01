# Audyt ZSTI Host

Audyt rozpoczęto 1 grudnia 2026 z rewizji `4f95b605e1f473b79b8531e80cb7458302ebf28a`. Prace są prowadzone w gałęzi `production-ready`. Przed zmianami utworzono i zweryfikowano pełny Git bundle poza repozytorium.

## Inwentarz

| Obszar | Implementacja i ustalenia |
| --- | --- |
| API | Fastify 5, TypeScript, Drizzle, PostgreSQL. Dotychczasowe migracje są wykonywane przy starcie. |
| Panel | React 19 i Vite, polski interfejs, responsywny CSS, jasny/ciemny/systemowy motyw. Monaco i xterm ładowane osobno. |
| Projekty | PHP i statyczny Docker oraz lekki hosting statyczny przez broker. Domyślne PHP wskazywało niezaimplementowany wspólny runtime. Poprawiono wybór. |
| Dysk | Obrazy ext4, limit 4 GiB na projekt, 50 GiB na konto, 120 GiB aktywnych obrazów. Rezerwacja miejsca i zapas hosta są egzekwowane przez broker. |
| Docker | Sieć per projekt, odczytowy rootfs, RAM/CPU/PIDs i logi. Backend miał bezpośredni socket administratora hosta. Trwa wydzielenie ograniczonego runtime. |
| Bazy | PostgreSQL platformy i współdzielona MariaDB z odrębnymi użytkownikami i grantami per baza projektu. Globalny obraz MariaDB ma 4 GiB. |
| HTTP | Caddy generuje konfigurację z listy projektów. Cloudflare Tunnel korzysta z origin na loopback. Własne domeny mają model danych, pełnego przepływu weryfikacji i TLS brak. |
| Pliki | Operacje względem deskryptorów, O_NOFOLLOW, atomowy upload, ZIP z limitami liczby i rozmiaru wpisów. Broker wymaga dalszych prób przeciążeniowych. |
| Terminal | WebSocket, kontrola Origin i uprawnień, ponowna walidacja sesji. Polecenia działają w kontenerze projektu. |
| SFTP/net2ftp | Klucze SFTP, chroot, osobne kontenery i sieci net2ftp. Zdalny SFTP wymaga prywatnej ścieżki dostępu. |
| Logowanie | Nowy Entra OIDC z PKCE/state/nonce, trwałe tid/oid, kontrola członkostwa i grup. Alternatywa szkolnego e-maila. Oddzielny administrator i TOTP. |
| Współpraca | Uprawnienia JSON per członek projektu, odrębne kontrole widoczności i zarządzania. |
| Pomoc i wiadomości | Rozmowy wsparcia, Telegram admin, prywatne/grupowe wiadomości, załączniki, Web Push i sygnalizacja połączeń. |
| Operacje | Compose, systemd, kopie lokalne i restic, przygotowywane instalatory Alma/Rocky i odtwarzanie migracji. |

## P0

- Potwierdzono `mount(ident)` z niezdefiniowanym identyfikatorem w brokerze. Poprawiono i dodano regresję.
- Nowy projekt PHP mógł powstać jako `shared_php` bez usługi PHP-FPM, bind mountów i przygotowania UID. Nowe projekty korzystają z implementacji Docker. Historyczne wpisy pozostają rozpoznawane do kontrolowanej migracji.
- Niepowodzenie tworzenia projektu pozostawiało sieć, obraz, kontener i rekord w stanie błędu. Dodano porządkowanie i wznowienie usuwania stanu tworzenia po restarcie.
- Bezpośredni dostęp backendu do Docker Socket umożliwiał przejęcie hosta po kompromitacji API. Wydzielenie runtime jest w toku i wymaga testów.
- Użytkownicy MariaDB mają wspólne fizyczne miejsce. Brak twardego limitu bajtów na pojedynczą bazę pozostaje blokadą dla otwartego niezaufanego hostingu.
- Konieczny jest odbiór rzeczywistej izolacji sieci, montowań i SELinux w VM przed publikacją.

## P1

- Generator środowiska pomijał `PG_ADMIN_PASSWORD` i `ADMIN_DB_PASSWORD`. Generuje teraz komplet podstawowych sekretów, chroni plik i odmawia nadpisania.
- Archiwa usuniętych projektów zużywały aktywny budżet. Rozdzielono aktywne rezerwacje i archiwa, przy zachowaniu kontroli wolnego miejsca.
- Rzadkie obrazy dopuszczały nadmierne przydzielanie dysku. Nowe obrazy rezerwują bloki przed formatowaniem z `nodiscard`.
- Regresja podziału quota powodowała zajęcie całego konta przez pierwszy projekt. Przywrócono podział między dostępnymi slotami, z minimum 64 MiB i cap 4 GiB.
- Brakowało odzyskiwania hasła, kontroli sesji i administratora TOTP. Dodano implementację oraz testy transakcji i replay.
- Rejestracja była otwarta, a weryfikacja poczty domyślnie pomijana. Publiczna rejestracja jest zamknięta. Szkolny wariant e-maila zawsze wymaga potwierdzenia.
- Brakowało CI. Dodano sprawdzanie typów, build, testy, audit npm i PostgreSQL integration.
- Kopie miały retencję 48 godzin. Domyślna retencja wynosi 7 dni, dodano opcję szyfrowanego wysyłania restic i przygotowanie migracji.
- Audyt npm wykazał krytyczną zależność `cross-spawn`, wysoką `zod` i kolejne problemy w Fastify, fast-uri, Nodemailer i DOMPurify. Zaktualizowano locki. Ostatnie sprawdzenie production dependencies obu aplikacji zwróciło 0.

## P2

- Własne domeny, zgłoszenia nadużyć i publiczna strona statusu wymagają uzupełnienia normalnych ścieżek aplikacji.
- Brakuje limitu całkowitego miejsca wiadomości i załączników na użytkownika oraz retencji sygnalizacji połączeń.
- Operacje administracyjne PostgreSQL są szerokie. Panel administratorski i klucze szyfrowania muszą pozostawać ograniczone do operatora.
- Kolejka mutacji w pamięci zakłada pojedynczą instancję backendu. Poziome skalowanie wymaga blokad bazy w każdym liczniku zasobów.
- Główne pliki panelu i routingu są mocno zagęszczone. Nowe logowanie wydzielono do modułów. Dalszy podział powinien zachować kontrakty funkcji i UI.

## P3

- W historii repozytorium występowało wiele kopii źródeł. Zachowano unikalne historyczne pliki w `versions/`, usuwając 37 identycznych duplikatów z `backups/`.
- Poprzedni STATUS zawierał wyniki z wcześniejszego serwera. Zachowano go jako zapis historyczny, a bieżący status opisuje oddzielnie wyniki tej gałęzi.
- Obrazy bazowe i pakiety APK/DNF wymagają trwałej polityki wersjonowania, skanowania i odnawiania.

## Zakres weryfikacji

Bieżące wyniki testów i blokady znajdują się w `STATUS.md`. Test z podpisanymi tokenami i test z dostawcą zastępczym nie potwierdzają zgody szkoły, rzeczywistego manifestu Entra ani odbioru zewnętrznej poczty.
