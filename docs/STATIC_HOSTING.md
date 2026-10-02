# Lekki hosting statyczny

Przy tworzeniu projektu użytkownik może wybrać jeden z dwóch trybów:

- **Kontener Docker** — dotychczasowy runtime dla stron statycznych i PHP. Zachowuje terminal projektu, logi kontenera, pakiety, SFTP i bazy danych.
- **Hosting statyczny bez kontenera** — wyłącznie HTML, CSS, JavaScript i pliki statyczne. Nie uruchamia kontenera per projekt, więc nie zużywa limitu aktywnych kontenerów projektu.

PHP pozostaje dostępne wyłącznie w Dockerze. Lekki projekt nie ma terminala, SFTP, logów kontenera, instalowania pakietów ani baz danych. Zarządzanie plikami i przyciski Start/Stop pozostają dostępne.

Oba tryby korzystają z tego samego limitu miejsca na koncie i tej samej izolowanej przestrzeni dyskowej. Stare projekty oraz żądania API bez pola `execution_mode` zachowują tryb Docker.

## Dostarczanie plików

Caddy tworzy dokładną trasę hosta projektu do backendu. Backend sprawdza rekord projektu, jego hostname, runtime, tryb i stan. Plik jest odczytywany przez istniejący root-owned storage daemon na Unix socket; katalogów projektu ani socketu nie montuje się w Caddy.

Storage daemon dekoduje ścieżkę jeden raz, otwiera elementy katalogu względnie do deskryptorów z `O_NOFOLLOW`, odrzuca dowiązania symboliczne i pliki specjalne, a katalog główny mapuje na `index.html`. Pliki PHP są zwracane jako zwykłe bajty `application/octet-stream` i nigdy nie są wykonywane. Nieznane hosty i wyłączone projekty nie otrzymują trasy.

Zmiana Caddyfile nadal przechodzi walidację przed podmianą pliku i wysłaniem sygnału przeładowania. Wdrożenie tej zmiany na działającym serwerze wymaga osobnego, przygotowanego deploymentu i kopii zapasowej.
