# Wspólny dysk konta — implementacja w toku

Docelowa semantyka: maksymalnie5projektów współdzieli1200MiB. Nie ma podziału
po240MiB i nie rezerwuje się pełnego limitu dla każdego projektu. Jeden projekt
może mieć1GiB, kolejny10MiB; nowe zapisy ogranicza łączne użycie konta.

Nie wolno wdrożyć samego sumowania rozmiarów plików lub zmienić tylko UI:
PHP, SFTP i terminal zapisują poza file-manager API. Periodic scan nie jest
hard quota. Zachowujemy kernel-enforced limit i izolację kont.

Pierwsza sprawdzana architektura: jeden preallocated loop/ext4 na konto,
oddzielne katalogi projektów i bind mounts pod dotychczasowe UUID paths.
Każdy projekt zachowuje własny UID/izolację runtime, a wszystkie projekty
właściciela konkurują o wspólną pojemność filesystemu. Inne konto ma inny
filesystem, więc pełny dysk jednego konta nie wypełnia drugiego. Host reserve
oraz globalny budżet nadal muszą obejmować wszystkie obrazy kont i legacy obrazy.

`tests/shared_account_pool.py` jest wyłącznie funkcjonalnym eksperymentem CI.
Tworzy osobne obrazy w prywatnym katalogu /tmp, montuje je bez exec/dev/suid,
pisze jako różne nieuprzywilejowane UID:1GiB i10MiB w jednym koncie, następnie
wymaga ENOSPC oraz udanego zapisu w drugim koncie. Sprawdza zachowanie zawartości
mniejszego projektu i tożsamość bind mountów. Nie otwiera danych platformy.
Bez jawnego opt-in disposable GitHub runner odmawia działania.

Ten eksperyment NIE jest nowym brokerem ani gotowym migratorem. Do wykonania:

- prywatna, trwała mapa owner→pool→project z recovery stanów pośrednich;
- integracja backend admission, plików i statystyk; brak dzielenia konta na slots;
- restore mountów przed runtime oraz kompatybilność Rust static mount checks;
- archiwizacja/usuwanie pojedynczego projektu bez naruszania rodzeństwa;
- backup/restore, SELinux/AppArmor i współdzielone projekty;
- testowana migracja legacy obrazu1200MiB, pełna weryfikacja plików i rollback.

Nie zmniejszono ani nie zmigrowano istniejącego obrazu na publicznym serwerze.
Nie włączono pozornej wspólnej kwoty, która omijałaby limity przy zapisie PHP.
