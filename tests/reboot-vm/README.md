# Odtworzenie pul po restarcie Ubuntu

Na odizolowanym stanowisku x86_64 uruchom jako użytkownik z dostępem do
/dev/kvm. Wymagane są Bash, curl, coreutils, Python 3, xorriso, qemu-img oraz
qemu-system-x86_64 z KVM. Przygotuj co najmniej 6 GiB wolnego miejsca
w /tmp i zapas pamięci dla maszyny z 2 GiB RAM. Jeśli /tmp jest w tmpfs,
zaplanuj również pamięć na pobrane pliki i zmiany dysku gościa.
Nie uruchamiaj na serwerze szkolnym.

```bash
tests/reboot-vm/run.sh
ZH_BOOT_POOLS=300 tests/reboot-vm/run.sh
```

Skrypt pobiera obraz Ubuntu 26.04 amd64 z wydania 20261212 i trzy pakiety
Dockera. Porównuje SHA-256 przed użyciem. Przy zmianie wersji zweryfikuj
podpis SHA256SUMS oraz podpis InRelease i skrót indeksu Packages przed
aktualizacją sum w repozytorium. Do pracy offline podaj katalog z plikiem
ubuntu.img i podkatalogiem packages z trzema plikami deb pod oryginalnymi
nazwami z docker.lock. Obowiązują te same sumy kontrolne.

Gość nie ma karty sieciowej ani współdzielonego katalogu. NoCloud dostaje
wyłącznie publiczny szablon konfiguracji, wskazane skrypty, jednostki systemd
i paczki z blokady wersji. Instalator testowy tworzy prywatną konfigurację
szkolną w gościu. Nie uruchamiaj setup.sh ani check.py osobno.

Pierwsza wersja testu używa jednego konta z dwiema witrynami i sprawdza
odmowę trzeciej. Druga tworzy 300 pul i po jednej witrynie w każdej.
Każdy projekt dostaje własny plik. Kontener BusyBox z obrazu zbudowanego
w gościu czyta pierwszy projekt przez montowanie tylko do odczytu.
Kontener ma limit 64 zadań jak w szkolnym profilu. Każdy udany etap
wymaga 10 odczytów Docker i zera odmów w pids.events.
Test sprawdza wszystkie pliki przez gniazdo brokera i ścieżkę statyczną.

1. provision instaluje brokera i Docker, tworzy pule i uruchamia kontener.
2. restored sprawdza czas gotowości brokera przed startem demona Docker,
   odtworzone pliki i ten sam kontener. Następnie tworzy testową blokadę.
3. fenced wymaga odmowy brokera z powodu przerwanej migracji, braku
   startu demona i niezamontowanych projektów. Odkłada wyłącznie własny
   znacznik testowy z prawidłowym identyfikatorem.
4. recovered ponownie sprawdza limity, pliki i kontener po restarcie.

Obie próby wymagają czterech pełnych rozruchów z różnymi identyfikatorami.
W trybie 300 pul przed etapem restored występuje jeszcze jeden niepełny
rozruch. Skrypt interrupt.py uruchamia własny proces QEMU i przerywa go
2,2 s po komunikacie startowym usługi magazynu. Odrzuca przebieg, jeśli
w logu pojawił się już komunikat gotowości brokera lub startu Dockera.
Następnie uruchamia tę samą maszynę z tym samym dyskiem. To próba utraty
procesu maszyny wirtualnej. Nie symuluje zaniku zasilania nośnika fizycznego.

Nie usuwaj rzeczywistego dziennika migracji na podstawie tego testu. Na serwerze obowiązuje procedura
w docs/SHARED_ACCOUNT_STORAGE.md.

Czasy są w mikrosekundach od uruchomienia jądra gościa, z wyjątkiem
storage_startup_us, który mierzy od uruchomienia procesu brokera do READY.
broker_peak_bytes oznacza szczyt cgroup całej usługi do zakończenia odczytów,
łącznie z pamięcią podręczną. Limit rozmiaru pojedynczego pliku QEMU wynosi
3 GiB. Dysk qcow2 jest rzadki i pomija zapis zer. Rezerwacja w gościu nie
potwierdza fizycznego miejsca na serwerze. Podstawowy profil nie uruchamia PHP ani baz danych.

## Opcjonalne bazy i PHP-FPM

Ten profil wymaga dodatkowo skopeo (testowano 1.25.2) oraz miejsca
na archiwa OCI i warstwy Dockera. Na hoście nie jest potrzebny demon Docker.

```bash
ZH_BOOT_SERVICES=1 tests/reboot-vm/run.sh
ZH_BOOT_SERVICES=1 ZH_BOOT_POOLS=300 tests/reboot-vm/run.sh
```

services.lock zawiera nazwę, wersję, SHA-256 indeksu platform w Compose
lub Dockerfile oraz SHA-256 manifestu Linux amd64. Przy aktualizacji
odczytaj manifest amd64 z odpowiedniego indeksu za pomocą skopeo inspect
--raw i sprawdź jego sumę. Skrypt odrzuca rozbieżność z wersją projektu
lub zmianę skrótu przy kopiowaniu. W trybie offline przygotuj również
katalog images obok ubuntu.img. Wykonaj z głównego katalogu repozytorium
na maszynie z siecią, podstawiając ścieżkę do katalogu artefaktów.

```bash
mkdir -p "$artifacts/images"
while read -r name version parent digest; do
  skopeo copy --preserve-digests "docker://docker.io/library/$name@sha256:$digest" \
    "dir:$artifacts/images/$name" || exit 1
done <tests/reboot-vm/services.lock
ZH_BOOT_SERVICES=1 ZH_BOOT_POOLS=300 tests/reboot-vm/run.sh "$artifacts"
```

Instalacja w gościu używa losowych haseł, osobnego wolumenu PostgreSQL
oraz montowania ext4 MariaDB z brokera. Wszystkie trzy kontenery działają
bez sieci zewnętrznej. Skrypt wykonuje SQL przez lokalne gniazda w kontenerach,
tylko podczas pierwszej instalacji tworzy tabele i zapisuje identyfikatory.
Po kolejnych rozruchach muszą wrócić te same kontenery i kompletne mapowania
projektów na właścicieli w obu bazach. Test sprawdza cgroups v2, zdarzenia
OOM, odmowy utworzenia procesu, brak nieplanowanych restartów oraz AppArmor.

Jeden kontener PHP używa obrazu bazowego FPM z projektu, konfiguracji
php.ini i pool.conf oraz plików pierwszej witryny w trybie tylko do odczytu.
Lokalny klient przesyła żądanie FastCGI do FPM i weryfikuje identyfikator
witryny oraz nazwę SAPI. Test nie obejmuje Nginx z finalnego obrazu PHP,
rozszerzeń aplikacji, publicznego HTTP, logowania, panelu ani ruchu klasy.
