# Broker runtime

Backend łączy się z usługą `runtime` przez `/run/zawertun-runtime/runtime.sock` we współdzielonym wolumenie Compose. Usługa runtime ma bezpośredni dostęp do gniazda Docker. Działa z siecią `none`, systemem plików tylko do odczytu i limitem zasobów. Jej obraz zawiera moduły standardowe Node.js.

Broker realizuje zamknięty zestaw operacji używanych przez panel. Każdy istniejący zasób musi mieć właściwą nazwę z UUID i etykietę właściciela projektu. Dla wcześniejszych wolumenów natywnego SFTP obsługiwana jest ich dokładna nazwa `zh-sshkeys-<UUID>`, ponieważ wcześniejszy kod tworzył je bez etykiet.

Tworzenie kontenerów jest sprawdzane względem kompletnych szablonów, obejmujących obrazy, bind mounty, użytkownika, capabilities, sieć, porty, CPU, RAM, liczbę procesów, katalogi tymczasowe i rotację logów. Dodatkowe pola żądania są odrzucane. Kontener projektu może montować własny katalog projektu. Port natywnego SFTP jest przypisany do `127.0.0.1`. Połączenia sieciowe są ograniczone do zasobów tego samego projektu i wymaganych punktów infrastruktury.

Tworzenie pakietów przyjmuje wyłącznie archiwum zawierające pojedynczy Dockerfile o ustalonej treści. Nazwy pakietów są ograniczone do listy używanej przez panel, a tag obrazu musi odpowiadać skrótowi tej listy. Obsługa terminala dopuszcza powłokę w istniejącym kontenerze projektu. Dla Caddy dostępne są walidacja wskazanego pliku konfiguracji i sygnał `SIGUSR1`.

Odpowiedzi `inspect` usuwają zmienne środowiskowe i konfigurację hostowych mountów. API Dockera dotyczące pluginów, swarm, pobierania obrazów, dowolnego `exec`, aktualizacji kontenerów, kopiowania plików i czyszczenia systemu są odrzucane.

Limity równolegle działających projektów i Net2FTP są sprawdzane wewnątrz kolejki brokera. Kolejka przyjmuje do 32 operacji. Połączenia terminalowe mają limit czasu 30 minut i ograniczoną liczbę zapisanych identyfikatorów `exec`. Ograniczenia użytkowników pozostają w backendzie, który przekazuje operacje zasobów wszystkich użytkowników przez jeden kanał.

Net2FTP korzysta z trzech osobnych kontenerów z systemem plików tylko do odczytu. Jego serwer SFTP buduje plik z hashem jednorazowego hasła w ograniczonym do 1 MiB katalogu tmpfs `/run/auth`. Hasło wejściowe jest montowane jako plik tylko do odczytu. Nie trafia do zmiennych środowiskowych kontenera. Zmienna `ZAWERTUN_NATIVE_SFTP_NETWORK` przyjmuje wyłącznie `zawertun-egress` albo izolowaną sieć `zawertun-sftp` z instalatora RHEL. Błędna wartość zatrzymuje uruchamianie brokera.

Przed uruchomieniem każdego kontenera broker sumuje limity RAM wszystkich działających kontenerów projektów, SFTP i Net2FTP. Nowa suma musi mieścić się w fizycznej pamięci hosta pomniejszonej o `HOST_MEMORY_RESERVE_MB`, domyślnie 2048 MiB. Minimalna rezerwa wynosi 512 MiB. Rezerwa obejmuje Linux, bazy danych, panel, Caddy i pozostałe usługi platformy. Przy serwerze z 4 GiB RAM i domyślnej rezerwie na kontenery projektów pozostaje 2 GiB. SFTP i Net2FTP również zużywają ten budżet. Uruchomienia są sprawdzane kolejno, co zapobiega przekroczeniu budżetu przy równoczesnych żądaniach.

Wartość rezerwy i liczbę kontenerów należy zatwierdzić pomiarem rzeczywistego obciążenia przed publikacją. Ręczne operacje administratora przez lokalny Docker CLI wymagają uwzględnienia tych samych ograniczeń. Kontenery odtwarzane po restarcie przez politykę Dockera zachowują wcześniej przydzielone limity. Zmiana wielkości pamięci serwera wymaga ponownej oceny aktywnych przydziałów.

Backend ma także dostęp do konfiguracji Caddy, danych platformy i brokera plików. Zabezpieczenie całej platformy wymaga ochrony tych uprawnień oraz aktualnego jądra i Dockera. Broker runtime wymaga testów z rzeczywistym Dockerem, SELinux i odtworzeniem migracji przed publikacją usługi.

Testy lokalne korzystają z właściwego klienta Dockerode i kontrolowanego serwera testowego Docker API.

```sh
cd apps/backend
npm ci
cd ../..
node --test apps/runtime/test/*.test.mjs
```
