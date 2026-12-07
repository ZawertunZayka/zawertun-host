# Broker runtime

## Bramka wydania Net2FTP

`NET2FTP_ENABLED=false` jest ustawieniem domyślnym. Panel pokazuje powód wyłączenia i udostępnia wbudowany menedżer plików oraz SFTP. Backend odmawia uruchomienia net2ftp i autoryzacji ramki kodem 503 `NET2FTP_UNAVAILABLE`. Zatrzymywanie starych instancji pozostaje możliwe. Próba ustawienia `NET2FTP_ENABLED=true` bez jawnego `ZAWERTUN_DISPOSABLE_STACK=true` zatrzymuje start backendu. Obie wartości służą wyłącznie badaniu jednorazowego środowiska.

Rzeczywisty test obrazów na AlmaLinux 9.9 z SELinux Enforcing potwierdził hasłowe logowanie SFTP, zapis i odczyt, odrzucenie złego hasła i ścieżki poza chroot oraz odczytowy rootfs. Pełny przepływ formularzy net2ftp pozostaje niedopuszczony do produkcji. Iframe bez `allow-same-origin` ma opaque origin, a przeglądarka nie wysyła cookie `SameSite=Strict` podczas wysyłania z niego formularza. Oddzielny test Chromium HTTPS odtworzył ten brak cookie. Podstawowe źródło net2ftp nie zapewnia samodzielnej ochrony CSRF w używanym trybie automatycznego logowania.

Przed włączeniem potrzebny jest odrębny, krótko ważny dostęp przypisany do projektu i aktualnej sesji oraz niezależny dowód CSRF formularza. Wymaga to testów odwołania sesji, IDOR, ataków z obcej ramki oraz rzeczywistego uploadu HTTP 20 MiB z pomiarem pamięci. Sandbox i polityka sesji panelu pozostają wymaganiami bezpieczeństwa.

## Uprawnienia i zasoby

Backend łączy się z usługą `runtime` przez `/run/zawertun-runtime/runtime.sock` we współdzielonym wolumenie Compose. Usługa runtime ma bezpośredni dostęp do gniazda Docker. Działa z siecią `none`, systemem plików tylko do odczytu i limitem zasobów. Jej obraz zawiera moduły standardowe Node.js oraz pakiet flock z util-linux.

Broker realizuje zamknięty zestaw operacji używanych przez panel. Każdy istniejący zasób musi mieć właściwą nazwę z UUID i etykietę właściciela projektu. Dla wcześniejszych wolumenów natywnego SFTP obsługiwana jest ich dokładna nazwa `zh-sshkeys-<UUID>`, ponieważ wcześniejszy kod tworzył je bez etykiet.

Tworzenie kontenerów jest sprawdzane względem kompletnych szablonów, obejmujących obrazy, bind mounty, użytkownika, capabilities, sieć, porty, CPU, RAM, liczbę procesów, katalogi tymczasowe i rotację logów. Dodatkowe pola żądania są odrzucane. Kontener projektu może montować własny katalog projektu. Port natywnego SFTP jest przypisany do `127.0.0.1`. Połączenia sieciowe są ograniczone do zasobów tego samego projektu i wymaganych punktów infrastruktury.

Tworzenie pakietów przyjmuje wyłącznie archiwum zawierające pojedynczy Dockerfile o ustalonej treści. Nazwy pakietów są ograniczone do listy używanej przez panel, a tag obrazu musi odpowiadać skrótowi tej listy. Obsługa terminala dopuszcza powłokę w istniejącym kontenerze projektu. Dla Caddy dostępne są walidacja wskazanego pliku konfiguracji i sygnał `SIGUSR1`.

Odpowiedzi `inspect` usuwają zmienne środowiskowe i konfigurację hostowych mountów. API Dockera dotyczące pluginów, swarm, pobierania obrazów, dowolnego `exec`, aktualizacji kontenerów, kopiowania plików i czyszczenia systemu są odrzucane.

Limity równolegle działających projektów i Net2FTP są sprawdzane wewnątrz kolejki brokera. Kolejka przyjmuje do 32 operacji. Połączenia terminalowe mają limit czasu 30 minut i ograniczoną liczbę zapisanych identyfikatorów `exec`. Ograniczenia użytkowników pozostają w backendzie, który przekazuje operacje zasobów wszystkich użytkowników przez jeden kanał.

Net2FTP korzysta z trzech osobnych kontenerów z systemem plików tylko do odczytu. Jego serwer SFTP buduje plik z hashem jednorazowego hasła w ograniczonym do 1 MiB katalogu tmpfs `/run/auth`. Hasło wejściowe jest montowane jako plik tylko do odczytu. Nie trafia do zmiennych środowiskowych kontenera. Zmienna `ZAWERTUN_NATIVE_SFTP_NETWORK` przyjmuje wyłącznie `zawertun-egress` albo izolowaną sieć `zawertun-sftp` z instalatora RHEL. Błędna wartość zatrzymuje uruchamianie brokera.

Plik jednorazowego sekretu ma tryb `0444` wewnątrz katalogu projektu z trybem `0700`. Prywatny katalog hosta blokuje odczyt przez innych użytkowników systemu. Bind mount przekazuje wyłącznie ten konkretny plik do dwóch pasujących kontenerów, a proces PHP działa jako UID 82. Backend tworzy plik bez `chown` i zachowuje `cap_drop: ALL`. Poprzednie pliki należące do UID 82 są usuwane podczas zwykłego zamykania net2ftp przez właściciela katalogu, a kolejne uruchomienie tworzy nowy sekret.

Aplikacja Net2FTP ma limit 128 MiB RAM, jeden proces roboczy PHP, katalog `/tmp` 32 MiB i oddzielny katalog `temp` 32 MiB. Dwa katalogi są potrzebne, ponieważ źródłowy uploader przenosi plik pomiędzy nimi, a przy oddzielnych mountach powstaje chwilowa kopia. Pliki mają limit 20 MiB, a limit treści HTTP i POST wynosi 21 MiB z zapasem na multipart. Oba proxy przekazują strumienie bez zapisywania całych żądań w odczytowym rootfs. Próba maksymalnego uploadu z pomiarem pamięci pozostaje warunkiem odbioru.

Przed uruchomieniem każdego kontenera broker sumuje limity RAM wszystkich działających kontenerów projektów, SFTP i Net2FTP. Nowa suma musi mieścić się w fizycznej pamięci hosta pomniejszonej o `HOST_MEMORY_RESERVE_MB`, domyślnie 3072 MiB. Minimalna rezerwa wynosi 512 MiB. Rezerwa obejmuje Linux, bazy danych, panel, Caddy i pozostałe usługi platformy. Przy serwerze z 4 GiB RAM i domyślnej rezerwie na kontenery projektów pozostaje 1 GiB. SFTP i Net2FTP również zużywają ten budżet. Uruchomienia są sprawdzane kolejno, co zapobiega przekroczeniu budżetu przy równoczesnych żądaniach.

Wartość rezerwy i liczbę kontenerów należy zatwierdzić pomiarem rzeczywistego obciążenia przed publikacją. Ręczne operacje administratora przez lokalny Docker CLI wymagają uwzględnienia tych samych ograniczeń. Kontenery odtwarzane po restarcie przez politykę Dockera zachowują wcześniej przydzielone limity. Zmiana wielkości pamięci serwera wymaga ponownej oceny aktywnych przydziałów.

Budowanie obrazu z dodatkowymi pakietami wymaga również 512 MiB wolnego budżetu poza rezerwą hosta. Budowa zajmuje tę samą kolejkę co uruchamianie kontenerów, więc równoległy start projektu nie może ominąć tej kontroli.

Przed budową broker odmawia dalszych obrazów, gdy wykryje co najmniej 32 zarządzane obrazy pakietów lub 6 GiB sumy ich pól `Size`. Zlicza dawne tagi `zawertun/php:pkg-*` i `zawertun/static:pkg-*` oraz nowe obrazy z etykietą `zawertun.package-image=true`, również po utracie tagu. Ten sam identyfikator obrazu jest liczony jednokrotnie, a współdzielone warstwy są rozliczane zachowawczo w rozmiarze każdego obrazu. Broker nie wykonuje automatycznego prune i nie usuwa cudzych obrazów.

Jest to kontrola przed rozpoczęciem budowy. Pojedyncza nowa budowa i cache buildera mogą przekroczyć wskazany próg. Nie jest to twarda quota systemu plików Docker. Warstwy po dawnych nieoznaczonych obrazach, całe miejsce `/var/lib/docker` i rezerwa wolnego dysku wymagają monitorowania oraz przeglądu operatora. Brak twardego limitu warstw i cache budowy pozostaje ryzykiem publicznego uruchomienia.

Backend ma także dostęp do konfiguracji Caddy, danych platformy i brokera plików. Zabezpieczenie całej platformy wymaga ochrony tych uprawnień oraz aktualnego jądra i Dockera. Broker runtime wymaga testów z rzeczywistym Dockerem, SELinux i odtworzeniem migracji przed publikacją usługi.

Testy lokalne korzystają z właściwego klienta Dockerode i kontrolowanego serwera testowego Docker API.

```sh
cd apps/backend
npm ci
cd ../..
node --test apps/runtime/test/*.test.mjs
```

W odrębnej maszynie z markerem `/etc/zsti-disposable-test`, SELinux Enforcing i zbudowanymi obrazami można uruchomić `sudo env ZAWERTUN_DISPOSABLE_STACK=true bash tests/net2ftp-sftp-smoke.sh`. Próba tworzy tymczasową prywatną sieć i kontenery, sprawdza rzeczywiste hasło SFTP, zapis/odczyt, chroot i odczytowy rootfs, a następnie usuwa zasoby testowe. Nie potwierdza routingu panelu ani uploadu HTTP. Te ścieżki wymagają osobnego odbioru pełnego stosu i przeglądarki.

## Wspólny writer lock z Rust

ENTRYPOINT najpierw blokuje /run/zawertun-writer/private/docker-writer.lock. Katalog0700 i plik0600 należą do UID procesu; links/hardlinks są odrzucane. Deskryptor9 przechodzi do Node i pozostaje otwarty do końca procesu. Konflikt kończy launcher kodem75, przed bind/unlink runtime.sock. Prywatny named volume runtime_writer nie jest dostępny dla backendu ani projektów. Nie usuwać lock file, także po awarii.

Przyszły Rust manager musi użyć tego samego wolumenu i inode. Sam lock nie wyłącza starych obrazów, restart policy Docker ani już przyjętych operacji daemona/terminala. SIGKILL nie jest potwierdzeniem quiescence. Pełny handoff i inventory/provisioning parity nadal wymagają osobnego odbioru; nie przełączać production na samym locku. Zmienna ZAWERTUN_WRITER_DIRECTORY jest konfiguracją zaufanego hosta/testu, nie parametrem klienta. Guard main sprawdza odziedziczony FD, lecz nie jest samodzielnym attestation flock. Pakiet pochodzi z [Alpine Linux flock](https://pkgs.alpinelinux.org/packages?name=flock); jego dokładną wersję trzeba utrwalić po teście obrazu do pakietu wydania.

Przy zmianie katalogu writer lock wszystkie katalogi nadrzędne muszą być zaufane i niepodmienialne; samo0700 na końcowym katalogu nie chroni przed niebezpiecznym rodzicem. Domyślny prywatny named volume zapewnia tę granicę.
