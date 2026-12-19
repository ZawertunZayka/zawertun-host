# Odtworzenie PostgreSQL, MariaDB i PHP-FPM na Ubuntu 26.04

19 grudnia 2026. Kod platformy z 1cc22c9, dodatkowy profil
[tests/reboot-vm](../../tests/reboot-vm/README.md) z tego wydania.
Lokalna VM KVM w QEMU 11.1.2 na i5-12450H, 2 vCPU i 2048 MiB RAM.
Ubuntu Server 26.04.1 amd64, Docker CE 29.9.3, AppArmor, cgroups v2.
Dysk qcow2 w tmpfs z pomijaniem zer i limitem rozmiaru nakładki 3 GiB.
Obrazy OCI zgodne z manifestami amd64 przypiętych wersji PostgreSQL
17-alpine, MariaDB 11.4 i PHP 8.3.36-fpm-alpine. Brak sieci zewnętrznej.

## Wynik

Pierwsza próba uruchomienia PostgreSQL przez nazwę po imporcie archiwum
OCI zakończyła się kodem Docker 125. Dokładna przyczyna nie została
potwierdzona. Po zmianie skryptu na wybór jednego nowo zaimportowanego
identyfikatora obrazu przeszły próby poniżej. Maszyna jest jednorazowa
i ma tylko jeden proces ładujący obrazy.

Każda inicjalizacja tworzy własne projekty, a w obu bazach osobną tabelę
testową, z parą UUID projektu i właściciela na każdy projekt. Po restarcie
skrypt wyłącznie czyta te tabele. Przed etapem odtworzenia w większej
próbie przerwano dodatkowy rozruch podczas montowania pul. W kolejnym
rozruchu ze znacznikiem migracji broker odmówił startu, a Docker nie
wystartował. Test odłożył wyłącznie własny znacznik i uruchomił gościa
ponownie. Potwierdzono ponowne użycie tych samych kontenerów, wszystkie
powiązania, odczyt danych z każdej witryny oraz kompletne odpowiedzi
FastCGI z właściwej witryny. Nie wystąpiły odmowy PID ani OOM w badanych
kontenerach. Sprawdzono rzeczywiste limity CPU, RAM i PID przez cgroups v2.

| Pule | Etap | Wiersze w każdej bazie | Uruchomienie brokera (µs) | Szczyt PostgreSQL (B) | Szczyt MariaDB (B) | Szczyt PHP (B) |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | Instalacja | 2 | 80824 | 80183296 | 133672960 | 16076800 |
| 1 | Po restarcie | 2 | 473919 | 50335744 | 185913344 | 75280384 |
| 1 | Po blokadzie | 2 | 442890 | 52113408 | 185974784 | 73834496 |
| 300 | Instalacja | 300 | 84449 | 82038784 | 132022272 | 13946880 |
| 300 | Po przerwaniu startu | 300 | 8103293 | 51081216 | 167563264 | 73916416 |
| 300 | Po blokadzie | 300 | 8094241 | 49696768 | 173535232 | 75497472 |

Szczyty cgroup obejmują pamięć podręczną do momentu pomiaru.
Nie należy ich sumować jako jednoczesnego obciążenia. Czas brokera
mierzy okres między uruchomieniem procesu i READY. Nie zawiera czasu
inicjalizacji baz. Po przerwaniu rozruchu 300 pul broker był gotowy
13208835 µs od uruchomienia jądra, a Docker wystartował po 13209864 µs.

## Zakres odbioru

Uruchomiono jeden proces główny FPM z ustawieniem ondemand i plikami
pierwszego projektu. Nie testowano końcowego obrazu z Nginx i mysqli,
połączenia aplikacji ucznia z MariaDB, sesji Entra, klasy korzystającej
z panelu, publicznej trasy przez Cloudflare ani fizycznego HDD. Wiersze
kontrolne nie są kontami szkolnymi. Oba warianty wykonano lokalnie.
CI testuje skrypt i negatywne przypadki, bez uruchamiania maszyny KVM.
