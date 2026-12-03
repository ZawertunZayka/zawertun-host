# Eksperymentalny inspektor runtime

Ten proces ma wyłącznie interfejs odczytu stanu kontenera `zh-p-<project-uuid>`. Używa Bollard przez wskazany Unix socket Docker i wystawia oddzielny prywatny Unix socket HTTP; przyjmuje `GET /v1/projects/<project-uuid>/owners/<owner-uuid>/state`. Oba UUID muszą być kanoniczne i małe litery. Odpowiedź zawiera tylko `running`, `status`, `exit_code`. Nazwa kontenera oraz etykiety `zawertun.project` i `zawertun.owner` muszą odpowiadać przekazanym UUID. Błędy, nieprawidłowa tożsamość i sprzeczne stany nie otwierają dostępu do danych. Do ośmiu jednoczesnych inspekcji, nadmiar i przekroczenie czasu zwracają HTTP 503. Nie zwraca środowiska, mountów ani sieci.

To nie jest zamiennik brokera Docker ani mechanizm autoryzacji uczniów: klient posiadający dostęp do gniazda może wskazać dowolne UUID. Wywołujący musi niezależnie sprawdzić dostęp do projektu oraz właściciela, a socket musi być prywatny dla zaufanych usług. Program wymaga jawnego `ZAWERTUN_EXPERIMENTAL_RUNTIME=1` oraz katalogu socketu kontrolowanego przez bieżącego użytkownika z prawami 0700. Nie konfiguruj go jako usługi produkcyjnej.

Executable nie wystawia operacji start/stop, tworzenia i usuwania kontenerów, przydziału zasobów, obsługi terminala/SFTP, sieci ani strumieniowania Docker. Nie implementuje API Dockerode i nie jest podłączony do backendu. Testy używają wyłącznie sztucznego Docker API na tymczasowym Unix sockecie; próba z prawdziwym Dockerem i SELinux nie została przeprowadzona.

```sh
cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-runtime-inspector
```

## Biblioteka control (eksperyment)

Konstruktor wymaga przejętego `WriterLock`. Controller i każda przyjęta operacja zachowują współdzielony guard do zakończenia; anulowanie klienta ani usunięcie ostatniego uchwytu nie zwalnia blokady w trakcie pracy Docker. To nadal blokada kooperacyjna: nie obejmuje starego brokera, restart policies ani administratora. Po błędzie transportu jawny reconcile wymaga niezależnego upewnienia się, że Docker zakończył wcześniej przyjętą operację; zakończenie future klienta nie jest dowodem zakończenia operacji demona.
`control::RuntimeControl` łączy operacje Bollard dla istniejących kontenerów z fair scheduler i lifecycle. Projekt wymaga jawnego `register(owner, project, desired)` oraz `reconcile`; `start` nie otwiera Unknown. `enable` zmienia tylko lokalny desired state i musi w przyszłości być skoordynowane z PostgreSQL. `stop` blokuje leases, unieważnia wcześniejsze oczekujące wake i kontynuuje przyjętą pracę po anulowaniu klienta. Leases wszystkich czterech typów blokują stop do zakończenia aktywności; po ich zakończeniu supervisor musi ponowić próbę. Maksymalnie osiem przyjętych operacji stop; Busy zachowuje ręcznie zatrzymany intent. Rejestr ma twardy limit 10 000 projektów i nie resetuje istniejących stanów. `idle_stop` ma stały próg 600 sekund i wymaga okresowego wywołania przez przyszłego supervisora.

Błędy/paniki mutacji zamykają operacje do jawnej inspekcji. Metody używają identity checks, lecz wymagają jednego właściciela Dockera: etykiety i kooperacyjna blokada nie chronią przed innym mutatorem. Nie podłączono resource ledger, PostgreSQL ani gateway, nie wyłączono Node broker i restart policies. Biblioteka nie jest udostępniona przez HTTP ani executable. Nie używać jej do rzeczywistych danych przed testami z Dockerem oraz odbiorem handoff/recovery i limitów zasobów. Testy koordynacji są testami fake-adaptera, nie kontenerów.
