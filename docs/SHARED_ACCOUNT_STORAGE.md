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

## Pierwszy moduł brokera

`scripts/shared_account_storage.py` implementuje niepodłączony jeszcze moduł:
preallocated account image, limit globalny/rezerwę miejsca, trwały manifest
pending/ready, generation fence i cross-process lock. Tworzy project bind mounts
z zachowaniem UUID paths, odrzuca obcego właściciela, stale generation i legacy
obrazy wymagające migracji. Sprawdza loop backing file, ext4 i mount flags.
Usage pochodzi z jednego account statvfs, nie sumy przydziałów projektów.
Restore odtwarza tylko zatwierdzone ready mounts przed dopuszczeniem runtime;
nie formatuje istniejących danych, nie ukrywa plików pod mountem i nie usuwa
pending/uncertain zasobów. Manifest i katalogi podlegają fsync.

CI eksperyment używa teraz tego modułu, obejmuje idempotence, obcy account,
stale generation, globalny budżet oraz fresh-process restore po rzeczywistym
unmount/remount. Pierwsza wcześniejsza próba samego mechanizmu filesystemów
f33b573:CI47779121891 przeszła. Wynik rozszerzonego modułu pozostaje w CI.

NIE importujemy modułu do działającego storage.py i nie migrujemy jeszcze
publicznego konta. Przed aktywacją trzeba połączyć lock z legacy allocator,
server-side admission/statystyki, archive/delete, backup/restore i migrację.
Sam moduł nie jest pełnym rozwiązaniem zgłoszonego problemu w publicznej wersji.

CI47780000821 dla acb89db zakończył się success po19jobs. Moduł przeszedł
rzeczywisty1GiB+10MiB, ENOSPC, izolację drugiego account i fresh-process mount
restore. To nie host reboot ani test ścieżek aplikacyjnych PHP/SFTP.
Nie przeniesiono istniejącego publicznego konta. Globalny limit legacy120GiB
pozostaje limitem także prototypu; nie mieści300pełnych poolów1200MiB.
Budżet hosta i zewnętrzne kopie trzeba osobno zweryfikować przed zwiększeniem
wielkości platformy. Nie zwiększono go automatycznie na działającym serwerze.
