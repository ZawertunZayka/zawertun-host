# Eksperymentalny Rust Static Reader

Ten katalog zawiera konfigurację do **oddzielnego środowiska testowego**. Nie instaluje ani nie włącza usługi automatycznie. Backend nadal odrzuca połączenie `STATIC_DELIVERY_BACKEND=rust` z `STORAGE_MODE=account`; poniższa konfiguracja nie znosi tej blokady ani nie dopuszcza wdrożenia produkcyjnego.

## Tryby i konfiguracja

`zawertun-static.service` uruchamia jeden proces z prywatnym socketem `/run/zawertun-static/static.sock`. Domyślnie działa tryb `project`, a automatyczne odświeżanie jest wyłączone. Zmienne ustawia administrator procesu, nigdy użytkownik projektu:

| Zmienna | Wartość domyślna | Znaczenie |
| --- | --- | --- |
| `ZAWERTUN_EXPERIMENTAL_STATIC` | wymagana `1` | Jawna zgoda na uruchomienie eksperymentu. |
| `ZAWERTUN_STATIC_STORAGE_MODE` | `project` | `account` włącza weryfikację współdzielonych bind mountów i manifestów. |
| `ZAWERTUN_STATIC_AUTO_RELOAD` | `0` | `1` włącza inotify wyłącznie w trybie `account`; pozostałe wartości są odrzucane. |
| `ZAWERTUN_STATIC_WORKERS` | `4` | Liczba współbieżnych operacji czytania, zakres 1–16. |
| `ZAWERTUN_STATIC_QUEUE` | `32` | Liczba oczekujących operacji, zakres 0–256. |
| `ZAWERTUN_STATIC_WAIT_MS` | `1000` | Czas oczekiwania na slot, zakres 50–5000 ms. |
| `ZAWERTUN_STATIC_KEEP_ALIVE` | `0` | `1` pozwala ponownie używać prywatnych połączeń Unix; nadal obowiązuje limit czasu połączenia. |

Tryb `account` wymaga roota, chronionych katalogów nadrzędnych, manifestów `account-meta` oraz rzeczywistych zamontowanych systemów ext4. Obecność `ZAWERTUN_STATIC_ALLOW_UNMOUNTED` w tym trybie jest błędem. Nie zmieniaj praw katalogów ani nie wyłączaj walidacji mountów, aby ominąć błąd startu.

Przykład drop-in w przygotowanym środowisku testowym:

```ini
# /etc/systemd/system/zawertun-static.service.d/account-test.conf
[Service]
Environment=ZAWERTUN_STATIC_STORAGE_MODE=account
Environment=ZAWERTUN_STATIC_AUTO_RELOAD=1
```

Po zmianie konfiguracji wymagane są `systemctl daemon-reload` i `systemctl restart zawertun-static.service`. `systemctl reload` nie odczytuje nowych zmiennych środowiska.

## Powiadomienia i bezpieczeństwo

Watcher jest zakładany na już zweryfikowanym deskryptorze `account-meta` przez `/proc/self/fd/N`. Deskryptor katalogu pozostaje otwarty przez cały czas obserwacji. Nie obserwujemy otwierania ani odczytu plików, więc sam odczyt indeksu nie generuje pętli odświeżeń. Nie ma publicznego endpointu sterującego ani skanowania wszystkich kont po nieznanym UUID.

Pierwsza zmiana uruchamia 50 ms debounce; kolejne zmiany nie przesuwają terminu w nieskończoność. Odświeżanie korzysta z istniejących ograniczonych slotów czytelnika. Zajęte sloty powodują ponowienie po sekundzie, tylko gdy pozostaje oczekująca zmiana. Przepełnienie kolejki inotify wymusza ponowny pełny, ograniczony skan.

Niepoprawny manifest nie zastępuje poprawnego indeksu. Każde otwarcie nadal sprawdza aktualny manifest, generację, stan projektu oraz zgodność źródła i celu bind mountu; zachowanie starego indeksu nie omija tych kontroli. Po poprawieniu manifestu następne powiadomienie może ponownie opublikować indeks. Utrata obserwowanego katalogu kończy obsługę i proces z błędem, zamiast pozostawiać działającą usługę bez powiadomień. `Restart=on-failure` wykonuje nową walidację przy starcie.

Proces obsługuje SIGINT oraz standardowy dla systemd SIGTERM: kończy przyjmowanie połączeń, zamyka zadania połączeń, dołącza własną pętlę odświeżania i usuwa tylko własny socket. Nie jest to obietnica dokończenia trwających odpowiedzi HTTP. Jednostka zachowuje domyślny limit zatrzymania systemd; nie ustawiamy krótszego limitu na podstawie samego czasu połączenia, ponieważ operacja blokująca systemu plików może trwać dłużej.

Obecny sandbox systemd nie ukrywa `/proc/self/fd` i nie filtruje wywołań inotify. `ProtectSystem=strict`, `PrivateDevices=yes`, `NoNewPrivileges=yes` oraz `CapabilityBoundingSet=CAP_DAC_READ_SEARCH` pozostają włączone: watcher nie montuje systemów plików ani nie wymaga `CAP_SYS_ADMIN`. `RestrictAddressFamilies=AF_UNIX` nie blokuje inotify. Dodanie `InaccessiblePaths=/proc`, nowych filtrów syscall, polityki SELinux lub AppArmor wymaga osobnego testu startu i powiadomień; nie rozwiązuj odmowy przez wyłączenie ochrony.

## Kontrola i rollback

W trybie `account` prywatne `GET /_health` zwraca `storage_mode=account` oraz `binding_attestation=1`. Nie potwierdza to stanu backendu, polityki domen ani gotowości całego hostingu do produkcji.

W obu wariantach `account` administrator może wykonać `systemctl reload zawertun-static.service`: `ExecReload` wysyła SIGHUP i zleca ten sam bezpieczny skan. Sukces polecenia oznacza wysłanie sygnału, nie potwierdzenie publikacji indeksu; sprawdź wynik w dzienniku i żądaniem testowego projektu. W trybie `project` SIGHUP nie zmienia indeksu.

Aby wycofać wyłącznie automatyczne powiadomienia, ustaw `ZAWERTUN_STATIC_AUTO_RELOAD=0`, przeładuj konfigurację systemd i uruchom usługę ponownie. Potem nowe projekty lub generacje wymagają zaufanego SIGHUP; aktualne kontrole stanu pozostają aktywne. Nie trzeba zmieniać danych, manifestów, UUID ani mountów.

Jeżeli testowano integrację backendu w obsługiwanym trybie, osobny rollback dostarczania plików polega na przywróceniu `STATIC_DELIVERY_BACKEND=python` i odtworzeniu kontenera backendu ze zweryfikowanej konfiguracji. Dopiero po potwierdzeniu odpowiedzi ze starej ścieżki można zatrzymać nieużywany reader. Nie usuwaj storage daemon, kont ani kopii zapasowych. Plik `compose.rust-static.yaml` jest jawnym nadpisaniem stagingowym, a nie domyślną konfiguracją.

## Weryfikacja

`tests/rust_shared_static_lab.py` obejmuje ręczny SIGHUP i osobną fazę automatyczną: nowy projekt bez restartu lub sygnału, stan `deleting`, błędny i poprawiony manifest, nową generację oraz zachowanie tego samego PID. Faza automatyczna kończy proces przez SIGTERM i wymaga kodu wyjścia 0 oraz usunięcia socketu w ciągu 10 sekund w tym środowisku testowym. Test wymaga prawdziwego, jednorazowego środowiska root z loop/ext4 i ma zabezpieczenie dopuszczające obsługiwany hosted runner CI. Nie ustawiaj fałszywych zmiennych runnera i nie uruchamiaj go na serwerze z danymi użytkowników.

Testy jednostkowe watchera działają bez uprawnień root i sprawdzają atomową podmianę, brak powiadomień od odczytów, utratę katalogu oraz odrzucanie niepoprawnych zdarzeń. Nie zastępują próby z pełnym sandboxem systemd, SELinux/AppArmor i rzeczywistymi mountami w docelowej dystrybucji.
