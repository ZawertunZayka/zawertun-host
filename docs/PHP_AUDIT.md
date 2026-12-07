# Odczytowa weryfikacja PHP w istniejącym executable

`zawertun-runtime-inspector --audit-php DOCKER_SOCKET` łączy rzeczywisty,
ograniczony snapshot SQLx z istniejącymi walidatorami PHP i sieci. Nie uruchamia
kontenerów, nie zapisuje konfiguracji i nie przejmuje roli writera.

## Prywatna konfiguracja operatora

Wymagane zmienne środowiskowe, przekazywane bezpośrednio procesowi:

- `ZAWERTUN_EXPERIMENTAL_RUNTIME=1`.
- `ZAWERTUN_AUDIT_DATABASE_URL`: prywatne połączenie PostgreSQL; maksymalnie dwa
  połączenia w puli. Nie umieszczać wartości w logach ani argumentach polecenia.
- `ZAWERTUN_AUDIT_PHP_IMAGE_ID`: niezależnie zatwierdzony immutable image ID,
  w formacie `sha256:` i 64 małe cyfry szesnastkowe.
- `ZAWERTUN_AUDIT_APPARMOR_PROFILE`: niezależnie zatwierdzony profil AppArmor;
  `unconfined` jest odrzucany. Ten tryb nie potwierdza SELinux/MCS na RHEL.
- `ZAWERTUN_AUDIT_PROJECTS_ROOT`: zaufany bezwzględny katalog projektów.
- `ZAWERTUN_AUDIT_PHP_NETWORKS`: zatwierdzone mapowanie sieci i infrastruktury.

Format mapowania, bez spacji i końcowego średnika:

```text
PROJECT_UUID=NETWORK_ID,CADDY_CONTAINER_ID_OR_-,MARIADB_CONTAINER_ID_OR_-;PROJECT_UUID=NETWORK_ID,-,-
```

Wszystkie ID Docker muszą mieć 64 małe cyfry szesnastkowe. `-` oznacza brak
danego endpointu. Lista musi dokładnie odpowiadać projektom PHP w bazie; pusta
wartość jest dopuszczalna wyłącznie przy braku projektów PHP. Powtórzone projekty
i sieci są odrzucane. To konfiguracja operatora, nie parametr API użytkownika.
Nie należy automatycznie tworzyć tej listy z metadanych badanego kontenera.
Pin infrastruktury musi pochodzić z niezależnie zatwierdzonego wdrożenia.

## Co jest sprawdzane

Snapshot PostgreSQL jest transakcją read-only/repeatable-read, obejmuje UUID,
właściciela, slug, immutable container ID, indywidualne kwoty, stan konta oraz
istniejący trwały intent wraz z wersją. Brak bootstrap intent lub stan wymagający
odzyskania kończy sprawdzanie odmową, bez automatycznych zmian bazy.

Polecenie odczytuje domyślne `Entrypoint`, `Cmd` i `Env` z osobno zatwierdzonego
obrazu. Nakłada wyłącznie istniejące wartości przepisu backend: `HOME` oraz `PS1`
wyliczone ze slug w PostgreSQL. Oczekiwania nie pochodzą z `Config` badanego
kontenera. Zmieniona komenda, dodatkowa zmienna lub rozbieżny klucz zmiennej
powodują odmowę.

Sprawdzane są wszystkie kontenery roli projektu z pełnego discovery, również
zatrzymane; brakujące, dodatkowe lub legacy statyczne kontenery nie są pomijane.
Obowiązują obecne ścisłe reguły PHP dotyczące mounts, namespaces, capabilities,
LSM, logów, restart policy `no` oraz zasobów. Domyślne granice tego pierwszego
trybu to 100 projektów PHP, 128 MiB RAM, 0,25 CPU i 64 procesy na projekt.
Rzeczywista kwota pamięci musi ponadto zgadzać się z zapisem PostgreSQL.
Wyższe istniejące limity wymagają osobno zatwierdzonej konfiguracji w przyszłym
rozszerzeniu; ten tryb nie podnosi ani nie zmienia limitów projektu.

Sieć musi zgadzać się z niezależnym pinem, mieć dokładnie oczekiwane endpointy
i zachować istniejące reguły izolacji. Piny Caddy/MariaDB wymagają także nazw
`zh-caddy`/`zh-mariadb`. Uruchomione kontenery zablokowanego konta lub ręcznie
zatrzymanego projektu są odrzucane. Włączony intent nie wymaga natomiast
uruchomienia kontenera: projekt może bezpiecznie spać.

Następnie wykonywane są drugie pełne discovery, ponowna walidacja, porównanie
metadanych kontenerów i sieci oraz świeży snapshot PostgreSQL. Tylko kolejność
już zweryfikowanych rozłącznych `Mounts` jest normalizowana; kolejność argumentów
polecenia ani inne pola nie są ignorowane. Cała operacja ma timeout 180 sekund,
a zapytania i połączenia mają krótsze limity.

Pomyślny wynik zawiera wyłącznie liczniki:

```text
php_metadata_verified=N running=M writer_ready=false host_attestation=false
```

## Ograniczenia i rollback

To diagnostyka metadanych, nie `VerifiedFleet`. Nie sprawdza jeszcze całej
polityki SFTP/net2ftp ani provenance wszystkich obrazów infrastruktury, aktywnych
sesji, efektywnego firewalla, cgroups lub systemu plików. Powtarzalny odczyt nie
dowodzi wyłączenia starego writera ani quiescence. Polecenie nie udostępnia
uchwytu do mutacji i nie aktywuje istniejących kontrolerów ani supervisora.

Nie zmieniać legacy `unless-stopped` na `no` automatycznie w celu uzyskania
pozytywnego wyniku. Takie przejście wymaga osobnego, kontrolowanego handoff.
Nie wdrażać eksperymentalnego writera na podstawie samego wyniku tej komendy.

Rollback tego komponentu polega na zaprzestaniu wywoływania opcjonalnej komendy
i użyciu poprzedniego executable. Nie ma migracji ani zapisów wymagających
odwracania. Siedem lokalnych testów komponentu nie jest testem pojemności
300 witryn ani pełnego stosu Docker/PostgreSQL.

## Prywatna zatwierdzona konfiguracja — 7 grudnia 2026

`--audit-approved-php DOCKER_SOCKET` używa tych samych chronionych ustawień
połączenia oraz niezależnych przypięć obrazu/sieci co `--audit-php`. Dodatkowo
wymaga `project_runtime_configuration` w stanie applied dla każdego PHP.
Brak tabeli, rekordu, pending/uncertain lub drift powoduje odmowę; nie ma fallback
do legacy obserwacji, zapisu bootstrap ani automatycznej naprawy kontenera.

Jedna bounded transakcja repeatable-read/read-only pobiera projekt, konto,
intent i prywatną konfigurację. Kontrolowane są owner, generation, container ID,
slug, RAM i pełna zgodność expected/applied recipe. Obraz i sieć muszą odpowiadać
niezależnym deployment pins; CPU i PIDs mają odpowiadać dokładnie zatwierdzonej
wartości, nawet jeśli inna wartość również mieściłaby się w globalnym ceiling.
Dwa Docker discovery i końcowy approved snapshot obejmują zmianę generation.
Historyczne start_requested/restore_mode nie zastępują bieżącego desired state.

Oryginalny `--audit-php` pozostaje jawną diagnostyką legacy read-only bez nowej
tabeli. Żadna z tych komend nie aktywuje writera. Guard dla restricted executable
weryfikuje teraz świeżą eligibility/desired oraz przechwyconą generację i recipe
przed wake; nie zamienia obserwacji DB w blokadę obejmującą operację Docker.
Produkcja nadal wymaga pełnej wyłączności writera i zweryfikowanego handoff.

Fresh start guard pobiera obecnie tylko konkretny project/owner przez
approved_project. Pełne approved_snapshot i dwa Docker discovery pozostają
w ścieżce startup/audit; targeted admission ich nie zastępuje. Dzięki temu cudze
pending provisioning nie jest globalną blokadą każdego poprawnego wake.
