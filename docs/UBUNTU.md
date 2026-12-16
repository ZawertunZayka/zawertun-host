# Wdrożenie ZSTI Host na Ubuntu Server

## Stan wsparcia

Ścieżka Ubuntu jest w przygotowaniu. Obsługiwany zakres instalatora to Ubuntu Server 24.04 LTS (Noble) i 26.04 LTS (Resolute), architektura amd64 lub arm64, systemd oraz cgroups v2. Wariant 26.04 wymaga szczególnie dokładnego odbioru z powodu krótkiego okresu dostępności tej wersji.

Na dziś przeszły testy planu instalatora, bramek wersji systemu, składni skryptów i śledzenia reguł zapory bez modyfikacji hosta. Nie przeprowadzono czystej instalacji Ubuntu w VM ani testów restartu, pełnego routingu kontenerów, przywracania kopii i rollback. Nie uruchamiaj instalatora na serwerze publicznym, dopóki te testy i próba migracji nie przejdą.

## Wymagania hosta

- Ubuntu Server 24.04 LTS lub 26.04 LTS, amd64 albo arm64.
- cgroups v2 z kontrolerami `cpu`, `memory` i `pids`, działający systemd i AppArmor.
- Dostęp administratora `root`, działający `apt` oraz wyjście HTTPS do repozytorium Dockera i GitHub Releases.
- Lokalny system plików pod `/opt/zawertun-host` obsługujący obrazy ext4, loop mounts i pliki sparse.
- Zapas dysku na wszystkie obrazy projektów, bazy, warstwy Dockera i minimum 5 GiB rezerwy platformy. Wymaganą pojemność oblicz dla rzeczywistych danych migracji.
- Dostęp sieciowy do Microsoft Entra ID. Cloudflare Tunnel wymaga połączeń wychodzących zgodnie z [wymaganiami Cloudflare](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/tunnel-with-firewall/).

Instalator nie otwiera publicznych portów, nie wyłącza UFW i wymaga Docker iptables integration oraz iptables-nft. Opublikowane originy są przypięte do loopback. Nie wyłączaj ani nie obchodź lokalnej polityki zapory.

## Czysta instalacja

Najpierw przygotuj host z wybraną wersją Ubuntu i kopię jego konfiguracji. Skopiuj sprawdzony checkout do `/opt/zawertun-host`, upewniając się, że nie istnieje wcześniejsza instalacja ani dane w tym katalogu.

```sh
cd /opt/zawertun-host
sudo bash scripts/install-ubuntu.sh --plan
sudo bash scripts/install-ubuntu.sh --prepare-only
```

`--prepare-only` instaluje Docker Engine, weryfikuje oficjalny klucz repozytorium, przypina Docker Compose V2 2.40.3 po SHA-256, konfiguruje systemd, brokera loop-storage, AppArmor i reguły `DOCKER-USER`. Wczesna blokada ruchu z mostów do hosta działa w osobnej oneshot-usłudze z `CAP_NET_ADMIN`; broker pamięci nie otrzymuje tej capability. Instalator zapisuje poprzednie wersje nadpisywanych plików konfiguracyjnych w `backups/system/ubuntu-*`. Jednostka platformy czeka na healthcheck usług Compose przed zakończeniem startu, a harmonogram kopii jest uporządkowany po tym starcie. Polecenie nie powinno być uruchamiane na istniejącym hoście Dockera.

Skonfiguruj `.env` jako plik root-owned z trybem `0600`. Ustaw szkolny Tenant ID, Client ID, Redirect URI i secret aplikacji Microsoft według [instrukcji Entra](MICROSOFT_ENTRA.md). Nie wpisuj hasła szkolnego użytkownika. Profil tunelu włączaj dopiero po skonfigurowaniu tokenu Cloudflare. Przed uruchomieniem sprawdź dostępność awaryjnego administratora w odizolowanym środowisku.

```sh
sudo bash scripts/install-ubuntu.sh --check
sudo bash scripts/install-ubuntu.sh --start
sudo bash scripts/install-ubuntu.sh --check
sudo systemctl status zawertun-host.service zawertun-storage.service zawertun-health.timer --no-pager
```

Dla ruchu przychodzącego skonfiguruj istniejący Cloudflare Tunnel, aby wskazywał origin platformy dostępny wyłącznie przez loopback. Aby włączyć profil Compose z kontenerem cloudflared, sprawdź token w chronionym pliku `.env` i uruchom:

```sh
sudo bash scripts/install-ubuntu.sh --with-tunnel
```

Flaga `--with-tunnel` uruchamia kontener cloudflared przez jednostkę systemd, która zarządza profilem Compose. Użyj jej, gdy ten host ma być konektorem. Jeśli tunel działa już na innym hoście, nie włączaj lokalnego profilu; skonfiguruj tam origin loopback osiągalny zgodnie z architekturą sieci. Skrypt nie zmienia DNS ani ustawień Cloudflare.

Kontrola po ponownym uruchomieniu:

```sh
sudo reboot
# po ponownym połączeniu
sudo bash /opt/zawertun-host/scripts/install-ubuntu.sh --check
sudo systemctl --failed
sudo journalctl -u zawertun-storage.service -u docker.service -u zawertun-host.service -b --no-pager
sudo iptables -S DOCKER-USER
sudo ip6tables -S DOCKER-USER
```

## Migracja istniejącej instalacji

Instalator Ubuntu celowo odmawia pracy, jeśli wykryje aktywny Docker, jego dane, zajęte katalogi projektów albo istniejące usługi systemowe Zawertun. Chroni to dane, ale oznacza, że instalator nie służy do aktualizacji ani nadpisania obecnego serwera.

Do migracji użyj wspólnej [listy kontrolnej migracji](MIGRATION.md) oraz narzędzi `scripts/backup.sh --migration`, `scripts/restore-migration.sh --verify` i `--restore-empty-target`. Przed pierwszym etapem sprawdź sekcje o kluczach SFTP, Entra, sekretach, zewnętrznych bazach PostgreSQL i Cloudflare. Przygotuj osobny, czysty host testowy lub maszynę wirtualną z Ubuntu i przeprowadź pełny cykl tworzenia kopii, weryfikacji, odtwarzania i ponownego uruchomienia. Nie zmieniaj działającego serwera, dopóki nie porównasz UUID projektów, właścicieli, ACL, domen, plików, baz, kluczy SSH/SFTP i logowania Entra.

**Nie uruchamiaj** czystego instalatora na serwerze z danymi „na próbę”; odmowa instalacji jest w takim przypadku oczekiwana. Nie kopiuj ręcznie katalogów z aktywnymi obrazami loop i nie uruchamiaj dwóch instancji platformy, które jednocześnie przyjmują zapisy użytkowników.

### Wycofanie zmian po próbie

Wyłącznie konfigurację etapu przygotowania, przed jakąkolwiek próbą startu platformy, można przywrócić poleceniem:

```sh
sudo bash /opt/zawertun-host/scripts/install-ubuntu.sh --rollback /opt/zawertun-host/backups/system/ubuntu-<identyfikator>
```

Rollback w dozwolonej wczesnej fazie przywraca zachowaną konfigurację i usuwa reguły izolacji sieci Zawertun. Po próbie startu platformy trwały marker blokuje tę ścieżkę, nawet jeśli inventory chwilowo wygląda na puste: zatrzymanie klienta nie dowodzi zakończenia przyjętych operacji Docker. Nie usuwaj markera, aby wymusić rollback. Managed lub platform-writer containers, nieznana faza i niedostępny/niejednoznaczny Docker powodują odmowę z zachowaniem izolacji. Celowo nie usuwa się pakietów Docker, obrazów, danych projektów ani montowań loop. To nie jest rollback kodu, obrazów ani migracji SQL. Aby wrócić do usługi po przełączeniu, zachowaj pierwotny serwer jako osobne źródło, sprawdź jego dane i ręcznie skieruj ingress Cloudflare na pierwotny origin. Uzgodnij zapisy użytkowników przyjęte po przełączeniu, zanim odrzucisz nowy host.

## Dzienniki i diagnostyka

```sh
sudo systemctl list-timers zawertun-health.timer zawertun-backup.timer apt-daily-upgrade.timer
sudo journalctl -u zawertun-health.service -u zawertun-backup.service --since today --no-pager
sudo findmnt /opt/zawertun-host/data/mariadb
sudo docker info --format '{{.CgroupVersion}} {{.CgroupDriver}} {{json .SecurityOptions}}'
```

Aktualizacje bezpieczeństwa Ubuntu są konfigurowane przez `unattended-upgrades` bez automatycznego restartu. Aktualizacje Docker, Compose i obrazów aplikacji wykonuj po utworzeniu kopii, sprawdzeniu odtwarzania i próbie integracyjnej.

### Izolacja podczas restartu usług

Obie jednostki ochrony sieci pozostawiają reguły w jądrze przy zwykłym
zatrzymaniu i restarcie usług. Instalator usuwa reguły jawnie dopiero po
kontroli zatrzymania kontenerów podczas wycofania instalacji. Przy odświeżaniu
reguł każda rodzina adresów ma własną transakcję iptables-restore --noflush.
Inne łańcuchy i reguły pozostają na miejscu. Nie jest to jedna wspólna
transakcja IPv4 i IPv6. Usterka jednej rodziny przerywa start platformy.

Wykonaj `bash tests/ubuntu-guard-netns.sh` w środowisku testowym
z iptables-nft. Test tworzy odrębną sieć bez interfejsów hosta i sprawdza
instalację, powtórzenie, nieudaną zmianę oraz jawne usunięcie reguł.
Wymaga obsługi unshare. Nie uruchamiaj testu w głównej przestrzeni
sieciowej bez izolującej części skryptu.
