# Eksperymentalna maszyna stanów PHP

Biblioteka rozdziela żądany stan `Enabled` / `ManualStopped` od obserwowanego stanu kontenera `Stopped`, `Starting`, `Running`, `Stopping` lub `Unknown`. Uśpiony projekt ma `Enabled + Stopped`; projekt zatrzymany ręcznie `ManualStopped + Stopped`. Ręczne zatrzymanie od razu blokuje nowe leases i po zwolnieniu aktywnych połączeń wymaga jawnego stopu kontenera. Stop ręczny podczas rozpoczętego startu nie anuluje operacji Docker: po jej ukończeniu, jeżeli kontener działa, `finish` zwraca `StopRequired`.

`Lease` chroni HTTP, terminal lub SFTP przed idle stop przez cały czas rzeczywistej pracy. Połączenia i sesje muszą posiadać właściwy lease od udanego otwarcia aż do całkowitego zamknięcia; kod gateway/SFTP/terminala jest odpowiedzialny za jego utrzymanie. Przejścia są serializowane w jednej instancji, a ticket z innym UUID, inną instancją lub starszą generacją jest odrzucany. Wynik nieznany przełącza stan na `Unknown`, który uniemożliwia przejścia do czasu zweryfikowanej obserwacji.

To wyłącznie eksperyment w pamięci. Nie steruje Dockerem, nie uwierzytelnia użytkowników, nie zapisuje żądanego stanu i nie koordynuje wielu procesów. `finish` można wywołać dopiero po faktycznym zakończeniu operacji Docker i sprawdzeniu jej stanu; timeout lub rozłączenie klienta nie spełnia tego warunku. Porzucenie ticketu pozostawia przejście zablokowane; supervisor musi zachować go do zakończenia operacji. Po restarcie wymagana jest synchronizacja operacji w toku i odtworzenie żądanego stanu z trwałej bazy, a następnie weryfikacja rzeczywistego kontenera. Biblioteka nie jest podłączona do produkcji.

```sh
cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-project-lifecycle
cargo clippy --locked --manifest-path rust/Cargo.toml -p zawertun-project-lifecycle --all-targets -- -D warnings
```
