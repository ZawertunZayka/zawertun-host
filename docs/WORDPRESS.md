# WordPress po polsku na ZSTI Host

## Przygotowanie bez pobierania na serwerze

Szablon jest opcjonalny. Domyślne `WORDPRESS_ENABLED=false` zachowuje
zwykły formularz PHP. Włączenie dotyczy tylko nowych projektów. Uczeń
wybiera **PHP 8.3 → Szablon projektu PHP → WordPress po polsku**.
Obowiązują te same limity projektów, PHP, aktywnych kontenerów i baz.
W szkolnej puli obu stronom służy razem 512 MiB. Szablon wymaga co najmniej
200 MiB i 5000 wolnych inode w chwili instalacji. To próg przyjęcia.
Faktyczne zajęcie po instalacji rośnie wraz z zawartością strony.

Na komputerze z dobrym łączem, w katalogu repozytorium, uruchom raz

```sh
python3 scripts/prepare-wordpress.py --download
python3 scripts/prepare-wordpress.py
```

Skrypt pobiera [polską paczkę z archiwum WordPress](https://pl.wordpress.org/download/releases/)
7.2 o rozmiarze 45 565 751 bajtów. Weryfikuje SHA-256 z
`docker/php/wordpress/SHA256SUMS`. Kolejne uruchomienia korzystają z lokalnego
pliku. Uszkodzona kopia zatrzymuje operację. Poprawny plik można zaimportować
przez `--source`. W repozytorium i archiwum źródłowym jest jedynie suma kontrolna.
Przenieś ZIP z `docker/php/wordpress/` razem z wydaniem, np. na nośniku USB.

W nowym katalogu wydania na maszynie próbnej, z plikiem ZIP z nośnika

```sh
python3 scripts/prepare-wordpress.py --source /mnt/usb/wordpress-7.2-pl_PL.zip
python3 scripts/prepare-wordpress.py
```

W lokalnym pliku konfiguracyjnym wydania ustaw pojedynczy wpis
`WORDPRESS_ENABLED=true`. Nie zmieniaj innych wartości. Sprawdź flagę
i przygotuj obraz z BuildKit

```sh
test "$(python3 scripts/prepare-wordpress.py --build-flag)" = true || exit 1
docker build --build-arg WORDPRESS_ENABLED=true -t zawertun/php:local docker/php
docker image inspect -f '{{index .Config.Labels "zawertun.wordpress"}}' zawertun/php:local
```

Oczekiwany wynik ostatniej komendy to `true`. Standardowy skrypt
`scripts/build-runtime-images.sh` odczytuje flagę samodzielnie.
Przy budowaniu innych warstw nadal mogą być potrzebne podstawowe obrazy
i pakiety systemowe. Dystrybucja WordPress nie wymaga pobierania na serwerze.
Przed próbą zastosuj zgodne wersje brokera storage, runtime, backendu i panelu
w Caddy. Postępuj według [procedury aktualizacji](UPDATES.md).
Nie uruchamiaj instalatora czystej maszyny na serwerze z danymi.

## Co sprawdzić w pilotażu

1. Załóż nowy projekt. Podaj własny login, adres e-mail do bazy WordPress
   i osobne hasło administratora. Nie używaj hasła Microsoft.
2. Otwórz adres HTTPS z panelu. Sprawdź logowanie pod `/wp-admin/`,
   zapis i prywatność szkicu, przesłanie obrazu, wylogowanie i restart.
3. Porównaj licznik zajętości konta oraz liczbę baz przed i po instalacji.
   Potwierdź izolację dwóch uczniów i brak odpowiedzi z panelu instalacyjnego.
4. Sprawdź wolne miejsce, pamięć i zdarzenia OOM przy pracy klasy.
   [Pomiar pojemności](CAPACITY_300.md) opisuje zakres dotychczasowych prób.

Projekt dostaje prywatną kopię plików i własne konto w MariaDB.
Połączenia zewnętrzne, automatyczny cron i modyfikacje oprogramowania
z pulpitu WordPress są ograniczone. Nie zakładaj działania poczty, odzyskiwania
hasła e-mailem, publikacji zaplanowanej ani instalatora wtyczek. Osoby
z dostępem do plików projektu mogą odczytać dane połączenia w wp-config.php.
Nadawaj im dostęp jak administratorom tej witryny.

## Awaria i wycofanie

- `WORDPRESS_BUSY` oznacza zajęty instalator. Następna próba po 15 sekundach.
- `WORDPRESS_DISABLED` wymaga sprawdzenia flagi i etykiety obrazu.
- `WORDPRESS_SPACE` wymaga miejsca i wolnych inode. Nie zmieniaj limitu
  działającego systemu plików podczas instalacji.
- Po błędzie lub utracie odpowiedzi najpierw sprawdź stan projektu i bazy.
  Po potwierdzeniu kontenera platforma zachowuje zasoby do wyjaśnienia.
  Stan `creating` lub `provision_failed` nie dopuszcza strony do publikacji.
  Nie ponawiaj instalacji na niepustym katalogu. Potwierdź identyfikator
  kontenera, przypisanie bazy i brak publikacji przed decyzją o usunięciu
  nieudanego projektu przez uprawnionego właściciela.
- Aby wyłączyć nowe instalacje, ustaw `WORDPRESS_ENABLED=false` i odtwórz usługę
  backendu z nowym ustawieniem w oknie obsługi. Zachowaj istniejące pliki,
  bazy i przypięte obrazy. Wyłączenie opcji nie cofa treści stron.
- Aktualizacja szablonu wymaga sprawdzenia nowego wydania, zmiany przypiętego
  pliku i sumy, przygotowania ZIP oraz ponownego zbudowania obrazu i testów.
  Nie aktualizuje istniejących witryn. Przed szerszym uruchomieniem potrzebna
  jest próba aktualizacji już zainstalowanych kopii oraz powrotu do ich
  poprzedniej wersji, z zachowaniem treści, konfiguracji i bazy.

Testy pamięci podręcznej uruchamia `python3 tests/test_wordpress_cache.py`.
Zadanie CI `wordpress-offline` korzysta wyłącznie z jednorazowego runnera
GitHub. Testuje instalację z przygotowanego obrazu przez gniazdo brokera.
Kontenery PHP i MariaDB używają wewnętrznej sieci bez opublikowanych portów.
