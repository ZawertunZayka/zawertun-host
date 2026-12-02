# Eksperymentalny inspektor runtime

Ten proces ma wyłącznie interfejs odczytu stanu kontenera `zh-p-<project-uuid>`. Używa Bollard przez wskazany Unix socket Docker i wystawia oddzielny prywatny Unix socket HTTP; przyjmuje `GET /v1/projects/<project-uuid>/owners/<owner-uuid>/state`. Oba UUID muszą być kanoniczne i małe litery. Odpowiedź zawiera tylko `running`, `status`, `exit_code`. Nazwa kontenera oraz etykiety `zawertun.project` i `zawertun.owner` muszą odpowiadać przekazanym UUID. Błędy, nieprawidłowa tożsamość i sprzeczne stany nie otwierają dostępu do danych. Do ośmiu jednoczesnych inspekcji, nadmiar i przekroczenie czasu zwracają HTTP 503. Nie zwraca środowiska, mountów ani sieci.

To nie jest zamiennik brokera Docker ani mechanizm autoryzacji uczniów: klient posiadający dostęp do gniazda może wskazać dowolne UUID. Wywołujący musi niezależnie sprawdzić dostęp do projektu oraz właściciela, a socket musi być prywatny dla zaufanych usług. Program wymaga jawnego `ZAWERTUN_EXPERIMENTAL_RUNTIME=1` oraz katalogu socketu kontrolowanego przez bieżącego użytkownika z prawami 0700. Nie konfiguruj go jako usługi produkcyjnej.

Nie ma operacji start/stop, tworzenia i usuwania kontenerów, przydziału zasobów, obsługi terminala/SFTP, sieci ani strumieniowania Docker. Nie implementuje API Dockerode i nie jest podłączony do backendu. Testy używają wyłącznie sztucznego Docker API na tymczasowym Unix sockecie; próba z prawdziwym Dockerem i SELinux nie została przeprowadzona.

```sh
cargo test --locked --manifest-path rust/Cargo.toml -p zawertun-runtime-inspector
```
