# Dostęp administratora do baz danych

W panelu administratora są dwa osobne wejścia:

- `https://db.zawertun.com` — phpMyAdmin dla baz projektów MariaDB. W panelu otwórz sekcję administracyjną, wybierz „Pokaż dane logowania” i zaloguj się jako `zh_admin`. Konto dostaje uprawnienia do każdej bazy projektu osobno, bez globalnego dostępu do serwera MariaDB.
- `https://pgadmin.zawertun.com` — Adminer dla PostgreSQL panelu. W panelu administratora wybierz „Pokaż dane połączenia”, a w formularzu Adminer wybierz PostgreSQL, serwer `postgres`, bazę `zawertun` i podane konto `zh_pgadmin`.

Rola `zh_pgadmin` nie jest superuserem i nie może zarządzać rolami ani tworzyć baz. Dostęp do jej hasła wymaga konta administratora Zawertun Host. Hasła są zapisane w `/opt/zawertun-host/.env`; interfejs nie umieszcza ich w URL ani logach.

Adminer dostępny jest przez istniejący wildcard Cloudflare Tunnel `*.zawertun.com`. Usługa jest wyłącznie w wewnętrznej sieci Docker; port PostgreSQL 5432 nie jest publikowany na hoście. `pgadmin` jest zarezerwowany i nie może być slugiem projektu.

Baza stanu platformy to PostgreSQL. Nie należy przenosić jej do phpMyAdmin ani używać konta MariaDB do logowania do PostgreSQL.
