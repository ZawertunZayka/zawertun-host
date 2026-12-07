# ZSTI Host na AlmaLinux 9 i Rocky Linux 9

Głównym systemem docelowym jest AlmaLinux 9 Minimal. Instalator rozpoznaje też Rocky Linux 9 i używa właściwego repozytorium Docker dla danej dystrybucji. Uruchom próbę na nowej maszynie wirtualnej. Przy przejściu ze starszej instalacji zachowaj działający serwer źródłowy do czasu odbioru odtworzonego środowiska. [Docker dla AlmaLinux](https://docs.docker.com/engine/install/almalinux/) · [Docker dla Rocky Linux](https://docs.docker.com/engine/install/rockylinux/)

## Wymagania

- Dedykowana maszyna z systemd, SELinux Enforcing, cgroups v2 oraz kontrolerami `cpu`, `memory` i `pids`.
- Docker Engine 28 lub nowszy oraz Docker Compose V2. Wcześniejsze wersje Engine miały ograniczenie izolacji portów publikowanych na adresie loopback w tej samej sieci L2. [Porty publikowane przez Docker](https://docs.docker.com/engine/network/port-publishing/)
- Dla próbnej instalacji przewidź co najmniej 2 vCPU, 4 GiB RAM i 30 GiB wolnego miejsca. Dla wdrożenia dobierz pojemność do rzeczywistych danych, sumy limitów obrazów projektów, obrazów Docker i wydzielonego miejsca na kopie. Instalator tworzy obraz MariaDB o pojemności 4 GiB, a platforma zachowuje 5 GiB zapasu przy przyjmowaniu nowych projektów.
- Ścieżka `/opt/zawertun-host` oraz lokalny system plików z obsługą plików obrazów i rozszerzonych atrybutów. Przechowuj kopie zapasowe także poza systemem plików projektów.
- Wyjście HTTPS do zatwierdzonych rejestrów i dostawców. Entra ID potrzebuje połączeń z usługą logowania Microsoft, a Tunnel potrzebuje wyjścia TCP i UDP 7844. [Wymagania sieciowe Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/)

## Przygotowanie nowego serwera

Umieść sprawdzony checkout w `/opt/zawertun-host` pod kontrolą administratora. Zachowaj dostęp administracyjny przewidziany przez operatora maszyny. Instalator obsługuje konfliktujące pakiety przez zgłoszenie problemu, tak aby decyzja o ich usunięciu pozostała po stronie administratora.

```sh
cd /opt/zawertun-host
sudo bash scripts/install-rhel9.sh --prepare-only
sudo bash scripts/install-rhel9.sh --check
```

Instalator pobiera pakiety przez DNF, sprawdza odcisk klucza repozytorium Docker, konfiguruje SELinux w Docker i buduje lokalne obrazy projektów. Zapisuje poprzednie wersje nadpisywanych plików konfiguracyjnych w katalogu `backups/system/rhel9-*`. Etap przygotowania uruchamia Docker, firewalld i broker danych. Usługi Compose oraz harmonogramy aplikacji uruchamia etap `--start`.

Przed pierwszym uruchomieniem skonfiguruj `.env` z prawami `0600` i właścicielem `root`. Przy migracji zachowaj dotychczasowe wartości i klucz szyfrowania zgodnie z instrukcją odtworzenia. Po przygotowaniu lub odtworzeniu danych wykonaj:

```sh
sudo bash scripts/install-rhel9.sh --start
sudo bash scripts/install-rhel9.sh --check
sudo systemctl status zawertun-host zawertun-storage zawertun-health.timer --no-pager
```

Dla nowego serwera bez importu danych można wykonać oba etapy poleceniem `sudo bash scripts/install-rhel9.sh`. Włącz szkolne logowanie dopiero po osobnej próbie Microsoft Entra i wejścia awaryjnego administratora.

## Docker Compose V2

Instalator zachowuje wymagany plugin Compose V2 w wersji `2.40.3`. Repozytoria Docker dla AlmaLinux i Rocky udostępniały podczas próby wyłącznie nowszą główną wersję pluginu. Instalator pobiera dlatego oficjalny pakiet EL9 z archiwum Docker dla CentOS, sprawdza zapisany SHA-256 i podpis RPM kluczem Docker. Obsługiwane architektury to `x86_64` i `aarch64`. Pakiet otrzymuje blokadę DNF Versionlock. Aktualizację Compose planuj osobno po przeglądzie bezpieczeństwa i próbie całego stosu. [Instalacja pluginu Docker](https://docs.docker.com/compose/install/linux/) · [Wydanie Compose 2.40.3](https://github.com/docker/compose/releases/tag/v2.40.3)

Publiczny komunikat bezpieczeństwa Compose o obejściu ścieżki OCI wskazuje poprawkę w `2.40.2`, zawartą w wybranej wersji. Przegląd tego komunikatu obejmuje błąd samego Compose. Audyt wszystkich przechodnich zależności Go oraz przyszłe poprawki wymagają dalszego monitorowania przez operatora. [Komunikat bezpieczeństwa Compose](https://github.com/docker/compose/security/advisories/GHSA-gv8h-7v7w-r22q)

## Pula adresów kontenerów

Domyślna pula Docker ma postać `172.30.0.0/16`, dzieloną na sieci `/28`. Zapewnia to przestrzeń dla tysięcy oddzielnych mostów projektów. Pierwsza sieć `/24` zostaje zarezerwowana dla współdzielonego mostu SFTP i wyłączona z automatycznych pul Docker, także dla `docker0`. Instalator odrzuca pulę nakładającą się na wykryte trasy LAN lub VPN. Jeżeli organizacja używa tego zakresu, wybierz przed przygotowaniem sprawdzoną prywatną sieć `/16`:

```sh
sudo env ZAWERTUN_DOCKER_ADDRESS_POOL=10.77.0.0/16 bash scripts/install-rhel9.sh --prepare-only
```

Wybór wymaga przeglądu adresacji całej organizacji, także sieci dostępnych przez wyłączone w chwili instalacji VPN. Instalator zgłasza odmienne istniejące `default-address-pools`, aby administrator mógł zaplanować ich zmianę i odtworzenie sieci. [Pule adresowe Docker](https://docs.docker.com/reference/cli/dockerd/#default-network-options)

## SELinux, dyski i sieć

- Broker montuje obrazy ext4 z opcjami `nodev,nosuid,noexec` i kontekstem `container_file_t:s0`. Sprawdza kontekst już zamontowanego obrazu. Broker obsługuje maksymalnie cztery równoległe połączenia i zamyka gniazdo po 15 sekundach. Odpowiedzi JSON operacji plikowych są kodowane i wysyłane pojedynczo, a limit cgroup brokera wynosi 512 MiB. Operacje modyfikujące systemy plików są serializowane, a odczyt zdrowia pozostaje dostępny podczas długiej operacji dyskowej. Usługa powiadamia systemd po zamontowaniu obrazów i udostępnieniu gniazda, a Docker czeka na gotowość usługi i reguły sieciowe.
- Moduł SELinux przypisuje gniazdu brokera typ `zawertun_storage_run_t`, backendowi typ `zawertun_backend_t`, a brokerowi runtime typ `zawertun_runtime_t`. Kontenery projektów korzystają ze standardowego `container_t`. Katalogi współdzielone przez powiązane usługi są oznaczone `container_file_t`. Granice między projektami nadal zależą od oddzielnych obrazów, konkretnych bind mountów i sieci Docker. Broker runtime ma dostęp do Docker Socket i realizuje wąski zestaw operacji. Backend łączy się z jego gniazdem Unix. Polityka SELinux nadaje dostęp do gniazda Docker wyłącznie domenie brokera runtime. [Tworzenie polityk SELinux dla kontenerów](https://docs.redhat.com/en-us/documentation/red_hat_enterprise_linux/9/html/using_selinux/creating-selinux-policies-for-containers_using-selinux)
- Firewalld zachowuje kontrolę nad strefami hosta. Niezależna tabela `inet zawertun_guard` blokuje nowe połączenia z mostów projektowych `zh*` do hosta i ruch przekazywany poza mosty projektowe. Docker zachowuje własne reguły i izolację sieci. SFTP używa dedykowanego bridge z `Internal=false`, ponieważ Docker nie publikuje portu loopback z sieci `Internal=true`; komunikacja między kontenerami jest wyłączona przez `enable_icc=false`, port wiąże się tylko z `127.0.0.1`, a egress blokuje filtr nft. [Docker i firewalld](https://docs.docker.com/engine/network/packet-filtering-firewalls/)
- Caddy publikuje porty 80 i 8443 wyłącznie na `127.0.0.1`. Dostęp SFTP również wiąże port z adresem loopback. Backend korzysta z istniejącej sieci wyjściowej do logowania Entra, transportu SMTP i powiadomień. Instalator nie dodaje reguł publicznego wejścia.

Diagnostyka na odrębnej maszynie próbnej:

```sh
getenforce
sudo docker info --format '{{.CgroupVersion}} {{.CgroupDriver}} {{json .SecurityOptions}}'
sudo docker inspect --format '{{.ProcessLabel}}' zh-backend
sudo ls -Zd /run/zawertun-storage /run/zawertun-storage/storage.sock
sudo matchpathcon /run/zawertun-storage/storage.sock
sudo findmnt -no TARGET,FSTYPE,OPTIONS /opt/zawertun-host/data/mariadb
sudo nft list table inet zawertun_guard
sudo ausearch -m AVC,USER_AVC -ts recent
```

Katalog i gniazdo brokera powinny mieć typ `zawertun_storage_run_t`. W pliku polityki reguła używa kanonicznej ścieżki `/var/run/zawertun-storage`, ponieważ reguły równoważności SELinux w RHEL mapują do niej `/run`. Sam wpis `/run` w polityce pozostawiał podczas próby typ `var_run_t` i blokował dostęp backendu.

Przetestuj dwie tożsamości szkolne, rozdzielenie plików i baz oraz dostęp przez osobne kontenery. Uruchom w maszynie próbnej ponowny rozruch i sprawdź odtworzenie montowań, dostępności usług i wcześniej ustawionych stanów projektów. Po próbnym przeładowaniu firewalld sprawdź ponownie tabelę `zawertun_guard`, połączenie z panelem po loopback i odrzucenie nowych połączeń do hosta z mostu projektowego.

## Cloudflare Tunnel

Aby zainstalować pakiet i jednostkę hostowego konektora, dodaj `--with-tunnel` do etapu przygotowania. Podczas odbioru pozostaw roboczy tunel na dotychczasowym hoście. Jeżeli sprawdzasz ruch przez Cloudflare, użyj odrębnej konfiguracji próbnej.

Na docelowym hoście plik `.env.cloudflared` z tokenem powinien należeć do roota i mieć tryb `0600`. Instalator uruchamia konektor podczas `--start`, jeżeli pakiet i plik są obecne. Ustaw origin w istniejącym tunelu na `http://127.0.0.1:80`. Dla nazwy panelu zachowaj nagłówek Host origin `panel-internal`. Tę konfigurację przeprowadź osobno w panelu Cloudflare podczas uzgodnionego przełączenia. [Pakiety Cloudflare](https://pkg.cloudflare.com/) · [Konfiguracja Tunnel](CLOUDFLARE_TUNNEL.md)

## Monitorowanie, aktualizacje i cofnięcie zmian

```sh
sudo systemctl list-timers zawertun-health.timer zawertun-backup.timer dnf-automatic-notifyonly.timer
sudo journalctl -u zawertun-health.service -u zawertun-backup.service --since today
sudo dnf updateinfo list --security
```

Jednostka monitorująca co minutę sprawdza lokalne API i gotowość włączonego konektora. DNF Automatic raportuje dostępne aktualizacje. Aktualizacje systemu, Docker, baz danych i obrazów aplikacji wykonuj w oknie serwisowym po kopii i próbie odtworzenia. Powiadomienia zewnętrzne można podłączyć do istniejącego monitoringu organizacji. [Automatyzacja aktualizacji w RHEL 9](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html/managing_software_with_the_dnf_tool/assembly_automating-software-updates-in-rhel-9_managing-software-with-the-dnf-tool) · [Kopie zapasowe](BACKUPS.md)

Podczas migracji zachowaj migawkę VM przed instalacją i kolejną przed importem. W razie problemu z nowym hostem zweryfikuj, że stary serwer ma właściwe dane, a następnie skieruj ruch z powrotem do starego origin. Każdy zapis przyjęty na nowym hoście po przełączeniu wymaga uzgodnienia z kopią źródłową przed cofnięciem. Pliki zapisane pod `backups/system/rhel9-*` pomagają cofnąć lokalne konfiguracje jednostek. Pełne cofnięcie polityki, pakietów i montowań na przygotowanej maszynie wykonaj przez migawkę VM. Nie używaj katalogu danych z jednego środowiska w obu aktywnych stosach.
