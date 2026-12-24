## 2026-12-24 — PHP runtime preview

- Bound pre-dispatch wait, coordinate overlapping identity checks and reclaim confirmed lease refusals.
- Extend the disposable Docker exercise with idle sleep and parallel HTTP wake.

## 2026-12-24

- Add an optional offline Polish WordPress template for new PHP sites.
- Share database quota admission between manual and template provisioning.
- Verify restart, administrator login and draft privacy in isolated Docker.

- Update mysql2 to 3.27.0 for GHSA-f763-mv98-7rv9.
- Recover incomplete Net2FTP stacks on explicit start, recheck all three
  container identities and reject ambiguous state before cleanup.
- Test broker isolation and session races on disposable data.

## 2026-12-20

- Added disposable-only standalone Net2FTP sign-in and per-project password rotation in SFTP settings.
- Fixed Net2FTP SFTP upload contents and Polish text encoding in the pinned client build.
- Added real client browser tests and isolated PostgreSQL authorization tests.
- Fixed HTTP 500 in the nginx gateway and added a two-project Docker test with Chromium.

## 2026-12-19 — Service recovery in the Ubuntu guest

- Add an optional offline PostgreSQL, MariaDB and PHP-FPM reboot scenario
  with pinned images, persisted project identities and cgroup checks.

## 2026-12-19 — Ubuntu storage reboot test

- Added an offline Ubuntu 26.04 guest with pinned artifacts to exercise the
  actual storage unit and Docker ordering on one shared or 300 separate pools.

## 2026-12-19 — Cancelled quota maintenance

- Require ownership and UID agreement with restored storage before
  restarting a runtime. Recheck SQL approval after mount verification.
- Exercise two projects on one real ext4 pool through the SQL quota
  change and PHP/SFTP handoff in the hosted CI job.
- Report per-device I/O and reject interrupted container lifetimes in the school load test.
- Prevent resuming banned accounts or stale PHP memory allocations.
- Verify original storage and live broker routes before selectively resuming
  PHP and SFTP after a pre-SQL cancellation. Reject conflicting outcomes
  in both the normal and cancelled recovery paths.

## 2026-12-16 — Startup, routing and service recovery

- Preserve Ubuntu isolation during service stops and update each family
  in one transaction. Allow slow pool recovery while it makes progress.
- Check existing Caddy and MariaDB attachments before reconnection.
- Add a private capture, drain and selective resume procedure for approved
  PHP and SFTP containers across a completed quota migration.

## 2026-12-16 — Broker release switch

- Stage the four Ubuntu storage modules together and retain the original
  directory on atomic installation. Retry and rollback compare both
  fingerprints and require the original pinned configuration.

## 2026-12-16 — Shared storage display

- Clamp an explicit legacy project cap above the new account quota when
  creating a target environment. Preserve the source for rollback.

## 2026-12-16 — Local broker unit

- Added an offline mask and restore tool for static Ubuntu broker units.
  A mismatched digest, pending journal on restore or unmasked Docker
  blocks the requested operation.

## 2026-12-16 — PostgreSQL maintenance

- Bundle the quota SQL client without the application environment.
- Stage PostgreSQL 17 from the local pinned image and rehearse SQL changes in a private cluster.
- Require offline service fences, cluster identity and matching evidence before each maintenance step.

## 2026-12-16 — School resource limits and recovery

- Bound scheduler admission time and release rejected pre-start activity slots.
- Check every account binding in the optional mixed shared-storage workload.
- Allow a fenced return to original images after interrupted publication before SQL apply.
## 2026-12-16 — Backup verification, quotas and load tests

- Check every restic snapshot against the source inventory before retention.
- Bind existing 512 MiB images to the original mixed-batch evidence.
- Add an optional aggregate soak request rate and count HTTP 429 responses.
- Honor the configured user and project limits during account seeding.

## 2026-12-16 — Runtime recovery and backend dependencies

- Verify active PHP recovery with PostgreSQL and Docker after manager death.
- Use one checked reservation calculation for admission and recovery audits.
- Update transitive backend semver to 7.8.6.

## 2026-12-15 — Runtime scheduler

- Preserve worker capacity and release the project entry after a panic
  during start construction.
- Retire the timeout task on completion and include scheduling delay
  in the queue deadline.
- Add a hosted Docker crash scenario during a pending manual stop.

## 2026-12-15 — Restore validation

- Reject empty or invalid compressed PostgreSQL and MariaDB dumps before
  restoring settings, including damaged trailing gzip members.
- Bound checksum manifest reads according to the actual artifact names.
- Check SQL streams once during backup while retaining gzip checks for
  the remaining archives.

## 2026-12-15 — Ubuntu backend

- Apply reserved subdomain checks and MariaDB provisioning safeguards.
- Limit statements for newly provisioned and restored tenant accounts to
  ten seconds. Existing database accounts retain their grants.
- Extend the disposable PHP routing test to disable the owner after a
  successful request and require a private 404 through the same route.

## 2026-12-14 — Private PHP HTTP reads

- Add bounded GET and HEAD streaming to the experimental backend reader.
- Recheck school subdomain, owner, container and SQL intent across wake.
- Exercise a cold PHP request and a denied request during manual stop in CI.

## 2026-12-14 — Background process checks

- The Rust PHP stop path checks the process tree when Docker reports no exec
  sessions. A live background process can defer a stop after shell exit.
- The idle supervisor counts late activity vetoes as deferred stops.

## 2026-12-14 — Runtime restart checks

- Verify recovery marker contents and identity across process restarts.
- Recheck permissions and intent versions after Docker inventory reads.
- Index PHP, SFTP and network bindings by project during fleet validation.
- Preserve the resource reservation when a live Docker exec delays a stop.
- Separate pending-stop diagnostics from privileged activation.

## 2026-12-14 — Managed terminals in the disposable runtime

- Fastify checks current permissions before attaching and before exposing the
  terminal. A rejected managed operation cannot retry through the legacy path.
- Rust owns shell startup and the private TTY stream in the integration lab.
  Stop waits for confirmed Docker exec exit even if the WebSocket disconnects.
  The listener accepts up to 32 concurrent tasks and drains them on shutdown.
- The Docker integration test now runs two simultaneous terminals, ends one
  normally and drops the other while a foreground command is still running.
- CI pins checkout and setup-node by commit. The application tests retain
  Node.js 22 and the browser job retains Ubuntu 24.04.

## 2026-12-12 — rollback and PostgreSQL reconciliation (CI pending)

Filesystem rollback now has durable rolling_back/rolled_back intent, inverse
no-overwrite renames, exact raw-manifest restoration and resume barriers. Both
images/fence remain. Root lab adds three reverse abrupt-exit boundaries and
read-only verification of restored source and retained candidate. Local34quota
unit tests passed. No service activation, config/DB mutation by rollback library.
Separate pure PostgreSQL library builds bounded narrow owner/project/request
CAS plans and updates only quota values. Apply/rollback use capacity advisory
lock and append-only transaction/hash audit markers for lost-ack replay. Auth
secrets and request prose are excluded. Dedicated disposable PG fixture added;
local TypeScript check passed, real PG results await CI. Actual orchestration
still must keep backend stopped, phase PG separately from all-Docker-off FS
operations, and coordinate uniform global config and unallocated reservations.
No production changes.

## 2026-12-12 — real fenced publication accepted

CI48990428728 atcbc18c1:19/19success. Real ext4 fixture confirms fresh-process
resume after old/candidate image renames and metadata replacement, idempotent
publication, retained source/raw manifest and read-only new+retained filesystem
verification. The final state remains fenced. Journal/shrink/oversized-content,
backup roundtrip and reader shutdown fixtures remain green. No production changes.
Local26quota tests include9publication cases and metadata-directory durability
before published intent. Remaining gates: actual rollback protocol, complete
versioned inventory, DB/config coherence, full operational quiescence/recovery
and a verified finalizer. No CLI, service activation or fence removal added.

## 2026-12-12 — fenced image publication (CI pending)

Added offline publication library owning backup→broker→writer locks. It checks
known consumers stopped, no loop mappings, private files, exact sizes/hashes and
ready owner/generation/bindings. Image renames cannot overwrite destinations;
old source image and raw manifest are retained. Resume classifies prepared,
old_retained, candidate_active and manifest_published, refusing ambiguity.
Observed files/directories are fsynced again on resume before journal advancement,
including the crash gap after metadata rename before directory fsync. Fence is
never cleared; no DB/config updates, rollback, service start or production CLI.
Local26quota tests pass (9publication). Hosted ext4 lab now kills child writers
after each image rename and metadata replacement, then resumes/verifies both
new and retained filesystems. Real CI result pending. No production changes.

## 2026-12-12 — durable intent accepted in real CI

CI48989261712 at81b8f4f:19/19success. Hosted real ext4 lab confirms abrupt
journal-writer exit retains the fence, verified intent reopens in a new process,
and partial replacement refuses inspection without deleting pending/temporary.
Copy shrink/readonly rollback/source SHA and oversized600MiB content preservation
pass. Existing backup roundtrip and reader shutdown checks remain green.
Backup capture race regression was reproduced before fix; capture now rechecks
fence under writer lock. No production changes. This proves intent durability
within process/crash fixture scope, not power-loss recovery or image publication.
Next gates: versioned full metadata inventory, actual image/config/DB publication,
interrupted-state recovery, trusted quiescence/global backup lock and finalizer.

## 2026-12-12 — durable quota intent and backup fence (CI pending)

Added root-only account-quota-copy-v1 journal using existing service/writer
locks and .account-migration.pending. Strict bounded duplicate-free JSON,
source+manifest+candidate hashes, transaction/generation CAS, monotonic phases,
exclusive create, file/directory fsync and atomic replacement. Interrupted
publication preserves pending+temporary and refuses inspection; abort retains
fence. No image operations, quiescence verifier, clear/finalizer or public CLI.
Backup now rechecks migration fence after acquiring writer lock; race reproduced
against previous code and regression passes with fix. Local11journal+1capture
+3geometry tests passed; real abrupt-process/reopen/partial-temp root test added.
Shrink failure also verifies600MiB payload digest and project metadata intact.
No production changes; full actual migration/rollback remains a separate gate.

## 2026-12-12 — real copy shrink accepted

CI48988424910 at20dd9b2:19/19success. Disposable real ext4 lab confirms1200→512MiB
copy shrink, two project UIDs, content/attributes/hardlinks, unchanged original
SHA256, read-only rollback and oversized refusal. Inode numbers are explicitly
not guaranteed. Existing shared ENOSPC/remount, legacy migration rollback,
backup roundtrip and lost-watch shutdown tests remain green. This is not a
production migrator or full-stack restore/300-site benchmark. No live images,
services, configuration, DNS or secrets changed. Next: durable publication
journal, interrupted-state recovery and operational migration/rollback acceptance.

## 2026-12-12 — copy-only ext4 shrink experiment (CI pending)

Added hosted-only disposable lab for original1200MiB → verified512MiB copy.
The original is retained, read-only/no-journal-replay mounted for rollback
verification and SHA256 checked unchanged. Two project UIDs, content, modes,
file/directory xattrs, symlink targets and hardlink relationships are checked
independently; old tree_sha alone does not cover xattrs/hardlink topology.
A separate600MiB payload must refuse shrink, without truncation. Geometry is
bounded/strictly parsed after resize and before clone-only truncation, even
under Python optimization. Three local parser tests passed. Real ext4 results
await CI; no production migrator, journal publication or server changes.

## 2026-12-12 — CI quota/default and watcher acceptance

CI48987822573 for1c9b7c7 completed19/19success. Real shared ext4 lab confirms
1GiB+10MiB unequal usage, kernel ENOSPC, separate-account writes and remount;
legacy migration rollback and shared backup roundtrip also pass. Reader lab
confirms automatic/SIGHUP reload, generation fences, SIGTERM and controlled
error/socket cleanup on watch loss. Backup marker explicitly retains
full_stack_restore=false and reader production_ready=false. Six assessment
unit tests pass locally, including subsequent competing/hardlinked lock checks.
No existing pool was shrunk and no production services/configuration changed.
Next storage gate is copy-only shrink experiment plus durable publication and
verified rollback, not metadata editing or live image truncation.

## 2026-12-12 — quota assessment and CI regression

Added a read-only offline assessment CLI for existing account pools: protected
existing locks, real mount/binding checks, pending-state fences, block/inode
usage and conservative backup/staging space. It never resizes or publishes and
always reports ready_for_migration=false. Six new unit tests pass; actual shrink
and rollback remain unimplemented/unaccepted. No production changes.
CI48987448132 and48987511210 ended18/19: legacy 1200-MiB fixture assumed the old
default. Fixed fixture with an explicit legacy limit, retaining ENOSPC/remount
assertions and restore under the new512default. Hosted reader lab also requires
controlled nonzero exit/socket cleanup after watch loss. New CI result pending.

## 2026-12-12 — agreed disk policy: 512 MiB / 160 GiB

Latest user decision sets new account pools to 512 MiB and the default global
active-storage ceiling to 163840 MiB (160 GiB). Three hundred new pools reserve
150 GiB. Keep 5-GiB minimum host reserve and actual disk allocation checks;
this is a storage budget, not proof of whole-platform 300-site throughput.
Explicit existing installation policies/images are not silently migrated.

## 2026-12-12 — account quota target 512 MiB

Per latest user decision, new backend/root/account-pool defaults agree on
512 MiB total per account, shared rather than split between projects. Existing
explicit configuration, project-count limits and real 1200-MiB images are
preserved. Regression verifies reading legacy metadata and refusing implicit
quota changes; 33 storage/policy and 10 migration tests passed. Existing pools
require verified offline migration before the new physical quota applies.
300 new pools need 150 GiB; unchanged 120-GiB platform budget admits 240.

## 2026-12-12 — static systemd shutdown

Experimental static executable now handles systemd SIGTERM through its owned
shutdown path. The mounted CI lab requires successful exit and socket removal;
local binary SIGTERM fixture and Clippy passed. Experimental configuration,
sandbox assumptions and manual/automatic reload rollback are documented in
infra/experimental/README.md. Full systemd/SELinux acceptance remains separate.

## 2026-12-12 — explicit physical storage budget

Root policy and broker share strict validation for PLATFORM_STORAGE_MB and
HOST_DISK_RESERVE_MB. Defaults remain 120 GiB and 5 GiB; real free-space and
preallocation checks are unchanged. Nine policy and 23 broker unit tests pass.
Code-backed capacity review identifies the 102-account default disk ceiling,
backup capacity and aggregate CPU constraints; no production limits raised.

## 2026-12-12 — automatic shared metadata notifications (experimental)

Root-pinned account metadata now supports opt-in inotify refresh with
`ZAWERTUN_STATIC_AUTO_RELOAD=1`. One owned loop coalesces events, retries bounded
worker contention, and stops serving if the watch is lost. Malformed manifests
cannot replace the verified index; fresh per-file fences remain mandatory.
Default manual SIGHUP mode and production backend gate remain unchanged.
Local static tests, fmt and strict Clippy checked; real mounted automatic
adoption is added to the existing hosted CI lab and awaits its result.
This does not establish 300-site capacity or activate the production reader.

## 2026-12-12 — trusted reload accepted

- CI48985673919 passed19/19; real ext4/bind fixture adopts projects/generations
  through SIGHUP without reader restart and keeps prior isolation checks.
- Production reader/runtime flags remain unchanged.

## Unreleased — bounded static index reload

- Atomic trusted SIGHUP refresh for experimental shared account reads.
- Preserve verified index on refresh errors; enforce global metadata bounds.
- Fix repeated directory enumeration sharing a dupFD cursor.
- Keep production gate and fresh per-file binding checks.

## 2026-12-12 — deployed and verified

- Graphite/blue panel and capacity overview deployed; two existing sites retained.
- Daily backup timer enabled; fresh account-format backup independently verified.
- Safe disk-full frontend messages deployed. Experimental shared Rust reads passed
  real mount CI; production Python reader and runtime writer policy unchanged.

## Unreleased — shared static attestation

- Experimental root-ready binding validation for Rust reads; default legacy mode
  and backend incompatibility gate preserved. No production activation.
- Real mounted wrong-bind lab added to CI; new project adoption still needs restart.
- Polish disk-full guidance distinguishes507and account pool quota exhaustion.

## Unreleased — product design (2026-12-12)

- Canonical DESIGN.md with graphite/blue light and dark themes, no new dependencies.
- Shared school identity on all three authentication entry screens.
- Live overview capacity, full-limit requests, PHP selection and retry states.
- Native collapsible update feed and responsive/contrast browser regression checks.

## Unreleased — Runtime supervisor acceptance

- Run the idle supervisor as an owned background task in the real Docker fixture.
- Bounded latest-sweep telemetry and automatic manual-drain acceptance.
- Coalesce own-account disk reads within one project-list request, preserving
  collaborator privacy and fresh reads on the next request.

## 2026-12-09 — deployed shared account pool

- Preserved existing project/data while enabling one1200MiB pool for up to5projects.
- Restored the existing Cloudflare container after maintenance; public health green.
- CI19/19 success; legacy backup retained alongside new shared backup format.

## Unreleased — shared account storage

- Account-level usage/admission and Polish shared quota UI, preserving legacy mode.
- Offline single-project migration with durable journal and prepublication rollback.
- Shared image/manifest/private archive backup validation and mount restore proof.
- Broker singleton lease, pending migration fence and distinct disk-full response.

# Historia zmian

## 2026-12-07 — shared account disk core (inactive)

- Jeden account filesystem zamiast równych project slices; kernel cap obejmuje wszystkich bezpośrednich writerów do bind mountów.
- Root-only moduł ze stanami pending/ready, trwałą mapą, generation fence i cross-process lock; legacy storage nie jest automatycznie adoptowane.
- CI47780000821:19jobs success, w tym rzeczywiste1GiB+10MiB, ENOSPC, izolacja kont i odtworzenie mountów w świeżym procesie.
- Brak aktywacji na publicznym serwerze; backend/migration/archive/backup integration pozostają wymagane.


## 2026-12-07 — persistent crash fence

- Trwały fd-relative marker, fsync pliku i katalogu, brak automatycznego clear na Drop.
- Ochrona inode, właściciela, permissions, hardlink/symlink i fork PID przy jawnym clear.
- Restricted Docker lab sprawdza odmowę ponownej aktywacji; realny proces-kill jest osobnym lokalnym testem.


## 2026-12-07 — targeted PHP admission

- Fresh wake sprawdza jeden projekt przez SQLx z filtrem UUID właściciela i projektu, zamiast parsować100recipe przy każdym starcie.
- Zachowano wszystkie target checks oraz pełny fleet audit przy startup.
- Dodano realne PostgreSQL regresje dla niezależnych pending/invalid projektów, błędnej własności, lock timeout i braku zapisów podczas admission.


## 2026-12-07 — approved PHP source i fresh wake admission

- SQLx approved snapshot obejmuje prywatną generację i recipe w jednej bounded RR/read-only transakcji; legacy audit pozostaje zgodny.
- Nowa opcjonalna komenda --audit-approved-php sprawdza osobno zatwierdzone pins i dokładne CPU/PIDs; brak lub niepewna polityka blokuje audit.
- Restricted executable przechwytuje approved recipe, sprawdza ją dwukrotnie i świeżo weryfikuje przed wake, pozostawiając zmiany desired/version w istniejącym mechanizmie.
- Rozszerzono realne PostgreSQL i Docker fixtures o applied source oraz odmowę resource drift; nie aktywowano writera na produkcji.


## 2026-12-07 — Docker transport i trwałe provisioning

- Jawne przypięcie wersji w rzeczywistym URI Bollard po read-only negocjacji zgodności 1.44–1.53; niezgodny daemon nie otrzymuje mutacji.
- Testy faktycznego Unix HTTP obejmują wersję, query, clone/timeout i fail-closed handshake.
- Prywatna generacyjna konfiguracja runtime, zatwierdzone image IDs, bezpieczna zamiana kontenera oraz ponowna autoryzacja przed publikacją projektu.
- Niepewne tworzenie zachowuje zasoby do niezależnego reconciliation zamiast automatycznego usuwania po restarcie.
- Zachowanie przejściowego stanu projektu i polskie komunikaty zamiast mylącego „Działa”.


## 2026-12-06 — remote activity ownership

- Coordinator-owned bounded activity reservations, idempotent start and explicit completion; supervisor keeps leases after HTTP listener loss.
- Fresh admission before allocating capacity; no automatic release of active/uncertain operations.
- Actual executable exercises activity control through private Unix HTTP.
- Fixed PostgreSQL initialization Unix socket and Docker graceful-stop/transport timeout mismatch found in real CI; no assertions removed.

## 2026-12-06 — executable runtime composition

- Istniejący Rust executable łączy prawdziwy PostgreSQL, pełny fleet verifier, writer lock, planner/ledger, Bollard, durable commands i supervisor w chronionym CI-only trybie.
- Dodano Unix peer authenticated bounded desired-state API enable/stop z CAS; nie wystawiono publicznego listenera ani niepełnego wake/lease API.
- Rozszerzono istniejący Docker lab o rzeczywisty izolowany PostgreSQL i uruchomienie executabla; testy komponentów nie są raportowane jako capacity300.

## 2026-12-06 — PHP trusted collection

- SQLx: ograniczony, spójny i tylko do odczytu snapshot PHP z istniejących projektów oraz rust_project_intents; ponowna walidacja wykrywa drift.
- PHP adoption: dokładne sprawdzenie Entrypoint/Cmd/Env z niezależnej polityki; dodatkowe zmienne, w tym LD_PRELOAD, nie są automatycznie zaufane.
- Istniejący rzeczywisty Docker fixture wyprowadza oczekiwania z przypiętego obrazu i jawnych ustawień lab, nie z badanego kontenera.
- Brak migracji danych, automatycznego bootstrap lub zmian production.

## Native SFTP audit w istniejącym Rust executable — 6 grudnia 2026

Dodano opt-in --audit-native-sftp do zawertun-runtime-inspector: rzeczywisty bounded SQLx read-only/repeatable-read snapshot prywatnej konfiguracji, dwa pełne Docker discovery i ponowna walidacja całej konfiguracji PostgreSQL. Klucz/komenda/Env oczekiwane pochodzą z bazy i osobno zatwierdzonego immutable image ID, nie z badanego kontenera. Brak private policy, pending/uncertain, drift, nil UUID, podwójne porty/IDs i running zablokowanego konta powodują odmowę. Współdzielone walidatory zachowują ścisłe wymagania sieci/volume i RestartPolicy=no; legacy unless-stopped nie jest automatycznie poprawiane.

To jednorazowa diagnostyka AppArmor, bez nowego daemona, socketu publicznego i Docker/DB mutacji. Sukces podaje tylko liczniki oraz writer_ready=false/host_attestation=false; nie tworzy VerifiedFleet. SELinux MCS wymaga niezależnego źródła polityki i ten tryb go jeszcze nie obsługuje. Lokalnie fmt/Clippy workspace-all-targets,14 testów audit i14 companion profile passed. CI47685055678 oraz47685060615 dla c74d2ec zakończyły się success po18 jobs. Rust workspace241passed +1 jawnie ignored external-Docker test; osobny realny Docker test oraz3 testy PostgreSQL przeszły. Rzeczywisty executable przeszedł5 kolejnych pozytywnych auditów jawnie przypiętej konfiguracji oraz odmowy restart/key/uncertain; zachowano SSH/chroot/key-rotation/restore testy. Poprawiono realnie wykryte różnice: daemon volume Mode=z (wyłącznie AppArmor bez SELinux labels), nieprzypięty initial port pozostaje odmową, Mounts metadata porównywane bez zależności od kolejności po walidacji obu snapshotów. Nie osłabiono SELinux, kontroli source/permissions ani fixed-port invariant. Nie uruchomiono nic na production. Instrukcja i granice: docs/NATIVE_SFTP_AUDIT.md.


## Admission po odtworzeniu — 6 grudnia 2026

Generator Caddy korzysta teraz z aktualnego join projects/users i nie publikuje routingu kont disabled/banned; dotyczy to również bezpośrednich ścieżek PHP omijających backend. Zmiana obowiązuje po zwykłym zweryfikowanym reload, nie usuwa automatycznie starego pliku konfiguracji. Naprawiono rzeczywistą ścieżkę restoreRuntime: snapshot state=running nie wystarcza do ponownego uruchomienia app/SFTP. Przed każdym startem sprawdzany jest aktualny właściciel, disabled/ban, runtime/mode i ręczne zatrzymanie. Blokady user→project pozostają do zakończenia callback start w wyłącznym trybie operator restore; nie zmienia się danych/quota/desired state, niedostępne konta pozostają zatrzymane. Utrata połączenia, globalny PostgreSQL transaction_timeout, kill procesu lub niepewny wynik brokera wymagają przerwania restore i niezależnego reconciliation; best-effort stop nie dowodzi quiescence. Nie jest to atomowa transakcja Docker/PostgreSQL ani pełny restore acceptance.

Lokalnie backend164/164 i TypeScript passed; dodano PostgreSQL fixture z dwoma pools, blokadą konta w trakcie start, drift właściciela/typu, expired/permanent ban, manual stop i lock timeout. CI47682116168 dla4f608e9 zakończył się success we wszystkich18 jobs, w tym nowy rzeczywisty PostgreSQL admission/routing fixture, Docker/SFTP, Rust, browser i dependency audits. Pierwszy route fixture CI47681961310 wykrył Result subclass zamiast plain array; poprawiono źródło bez osłabiania negatywnej asercji. Źródła zapisano w Git bundle; production bez zmian. Następny krok trusted inventory wymaga spójnego SQLx snapshot i pełnej polityki PHP/companion; istniejącego wymogu RestartPolicy=no nie wolno obniżyć dla legacy unless-stopped.


## Node writer drain — 6 grudnia 2026

Rzeczywisty broker zamyka admission przy SIGTERM/SIGINT i czeka na przyjęte handlers, kolejkę, pełne odpowiedzi Docker i upgraded sockets. Oddzielny rejestr exec nie znika po zamknięciu terminala; drain wymaga niezależnego Running=false. Timeout/przedwczesne zakończenie mutacji lub niepotwierdzony stan exec pozostawia sticky uncertainty i proces z flock zamiast deklarować bezpieczne zakończenie. Wprowadzono atomowe rezerwowanie limitu256 exec oraz epoch chroniący nowszy start przed opóźnionym inspect. Osobny znacznik start/transport blokuje usunięcie exec również podczas dispatch; zakończenie odpowiedzi ponownie zmienia epoch i wymaga świeżego inspect. Polling exec występuje tylko podczas shutdown albo ograniczonego odzyskiwania pełnego limitu.

Lokalnie36/36 testy brokera, w tym13 nowych regresji Unix HTTP/upgrade/concurrency, syntax i diff checks passed. Docker lab potwierdził prawdziwy idle SIGTERM exit0 i ponowne przejęcie lease. CI47678982431 dla f59c99c zakończył się success we wszystkich17 jobs; zachowano rzeczywisty SFTP i SIGKILL test. Wszystkie13 regresji drain przeszły także10 powtórzeń lokalnie. Nie jest to pełne handoff ani host attestation: SIGKILL/Docker stop timeout może wymusić zakończenie; niezależne recovery, restart policies, inventory oraz HTTP/SFTP/background leases nadal blokują uruchomienie Rust writera. Nie zmieniano production.


## Trwała konfiguracja native SFTP — 6 grudnia 2026

Dodano prywatną tabelę desired/applied SFTP z generation fence, blokadami user→project→configuration i atomowym zapisem portu. Rzeczywisty workflow zapisuje zamiar przed Docker, sprawdza niezależnie zatwierdzony obraz/sieć oraz nie usuwa kontenera po niepewnym commit. Nie odtwarza zaufanej konfiguracji z Docker Env. Uzupełniono ograniczony broker o read-only ID obrazu i filtrowane parametry skonfigurowanej sieci SFTP. Ponowne sprawdzenie blokady konta przy finalizacji zapobiega zatwierdzeniu startu po cofnięciu uprawnień; operator restore pozostaje zapisanym osobno trybem tworzenia zatrzymanego kontenera.

Lokalnie: backend162/162, broker23/23, TypeScript backend/frontend i bash syntax OK. Dodano rzeczywisty PostgreSQL concurrency fixture i disposable Docker/SSH test transferu, chroot, rotacji kluczy, zachowania plików/host key i stopped restore. CI47673169615 dla d582b86 zakończył się success we wszystkich17 jobs, w tym rzeczywisty transfer SSH, odmowa obcego/starego klucza, chroot, rotacja, zachowanie plików/host key/portu i wznowienie stopped restore. Pierwszy CI47672944151 zachowano jako failure: przed provisioningiem odrzucił niebezpieczne ancestry /opt GitHub runnera; jednorazowa VM teraz hardenuje /opt przed testem, bez osłabiania kontroli. Nie jest to pełny backup/restore ani test 300 witryn. Rust executable nadal read-only; trusted fleet collector i pełne quiescence/lease handoff pozostają blokadami. Nie zmieniano production.


- Fix explicit owner-process Rust writer unlock across concurrent fork/exec; add deterministic regression and pin the image-tested flock2.42.3-r1.

## Shared runtime writer protocol — 2026-12-06

- Make the Node broker image cooperate with the Rust flock writer protocol using a private volume and inherited process descriptor.
- Reject competing launcher startup before modifying the live Unix socket; add Linux process interop and disposable Docker image/crash tests.


## Idle supervisor / durable commands — 2026-12-06

- Respect durable-command fences in automatic idle sleep and manual-drain candidate/worker admission.
- Expose one registry-derived idle supervisor through DurableCommands without returning a raw controller clone.
- Count command-fenced work as deferred; retain existing error reporting and accepted-stop completion.


## Durable runtime commands — 2026-12-06

- Add bounded PostgreSQL CAS/manual-command coordination, cancellation-safe owned work and per-project uncertainty latches.
- Fence queued wake and fresh leases before persistence; retain active sessions and accepted runtime work.
- Add10 concurrency/failure regressions and real PostgreSQL command/audit/recovery coverage.


## Runtime startup integration — 2026-12-04

- Compose verified Docker fleet, complete companion resource accounting and staged durable-state recovery behind a private PreparedRuntime.
- Preserve resource denial/busy classification for every joined wake request; retain legacy scheduler API and bounded queues.


## Unreleased — capacity requests and runtime inventory

- Add Polish student/admin project request UI, persisted history/notifications and bounded24h approvals.
- Atomically consume reservations and safely restore them after confirmed provisioning cleanup.
- Add PostgreSQL concurrency/API tests and browser request workflows.
- Add bounded stopped/running Docker discovery, companion policy checks and complete referenced fleet graph validation.
- Extend disposable Docker CI to validate discovered fleet before Bollard stop/start.


## Code-only release packages — 4 grudnia 2026

Dodano create/verify dla deterministycznego archiwum kodu z niezmiennego commitu i SHA-256 każdego pliku. Odczyt pochodzi z Git objects, nie z working tree; .env, live data/backups, caches, dependencies i historyczne versions są wyłączone. Verifier czyta nagłówki po512B i payload strumieniowo; odrzuca links/PAX/GNU/traversal, duplikaty, uszkodzenia i dodatkowe gzip/tar dane przed ich użyciem.13 testów offline przechodzi; pełny Python suite67 passed. CI dodatkowo buduje i sprawdza realny pakiet repozytorium. To integralność/provenance, nie podpis wydawcy; wymagany jest zaufany expected-sha256. Brak extract/deploy/rollback i brak zmian serwera.

## Fail-closed installer rollback — 4 grudnia 2026

Usunięto ryzyko zdjęcia firewall guards przy istniejącym managed runtime. Automatyczny host-config rollback jest ograniczony do przygotowania hosta PRZED próbą startu platformy. Start zapisuje marker przez bezpieczne deskryptory i fsync pliku/katalogu przed Docker/systemd. Po próbie startu, nieznanej fazie, obecności writer/managed/restartable containers lub niepewnym Docker inventory rollback odmawia przed zmianami. Nie usuwa kontenerów użytkowników.21 sandboxcases i istniejące testy Ubuntu przeszły; dodano je do CI. To nie jest pełny rollback aplikacji/bazy; nie testowano go na produkcji.

## Staged runtime recovery — 4 grudnia 2026

RecoveryPlan sprawdza pełną, stronicowaną listę intents PostgreSQL względem niezależnie zweryfikowanego inventory PHP, następnie odtwarza stan przez inspekcje Docker. Limity rozmiaru/cursorów i timeouty są obowiązkowe; błąd nie ujawnia częściowego controller i nie wykonuje start/stop/zapisówDB. Zablokowane konto otrzymuje lokalny ManualStopped bez nadpisywania trwałego intent. Wynik PendingRecovery nie udostępnia controller przed jawnym activate_after_quiescence: sesje przeżywające restart managera wymagają niezależnego wygaszenia/odtworzenia.11 nowych testów; lokalny Rust workspace169 passed,1ignored Docker opt-in. Rozszerzono też jawny test PostgreSQL o recovery; jego realny wynik wymaga osobnego joba CI. Pełny executable/collector/handoff nadal nie jest gotowy.

## Domknięcie ręcznego stop — 4 grudnia 2026

Supervisor rozróżnia idle sleep i dokończenie istniejącego manual stop. Po opróżnieniu HTTP/SFTP/terminal/background leases dokańcza stop bez czekania600s i bez ponownego narzucania starego desired state. Nowe wake pozostają zabronione do jawnego enable; nowszy enable nie jest cofany przez zaległy drain. Zatrzymanie już przyjęte do wykonania zachowuje blokady po timeout; enable jest kolejkowany za operacją. Dodano3 regresje, dotychczasowe testy zachowano. Biblioteka nie jest jeszcze aktywowana na serwerze.

## Potwierdzony realny Docker test — 4 grudnia 2026

Commit48582c0: oba CI runs47308200984/47308215285 zakończyły się success, w tym rust-docker-adoption. Rzeczywisty PHP HTTP działał przed i po Bollard stop/start, a kernel potwierdził UID/GID1000, no-new-privileges, seccomp i cgroups v2 memory128MiB/swap0/CPU0,25/PIDs64. Docker potwierdził OomKillDisable=None; poprawka obsługuje ten format bez zezwolenia na true. Walidacja sieci śpiącego kontenera przeszła bez rozluźniania NetworkID. To test jednego środowiska, nie pojemności300 ani całej izolacji.

Zebrano też read-only baseline fizycznego serwera: Ubuntu26.04.1, i5-4440/4CPU,13336MiB RAM, HDD465,8GiB, Docker29.10.1/cgroups v2. Nie zmieniano usług, danych, sieci ani konfiguracji. Instalacja /opt/zawertun-host nie ma metadanych Git; przed wdrożeniem wymagane są identyfikacja snapshotu, backup i sprawdzony rollback.

## Disposable Docker CI — 4 grudnia 2026

Dodano job rust-docker-adoption na jednorazowym GitHub-hosted Ubuntu24.04. Buduje istniejący PHP image i sprawdza realny HTTP, UID/GID, AppArmor/no-new-privileges/seccomp oraz efektywne cgroups v2 RAM/swap/CPU/PIDs przed i po teście Rust stop/start. Test wymaga jawnego opt-in, przypiętych lab IDs i etykiet; poza tym środowiskiem skrypt odmawia pracy. Zwykłe cargo test pokazuje ten przypadek jako ignored; osobny CI job uruchamia go jawnie z --ignored.

Lokalnie sprawdzono kompilację, Clippy, format, składnię bash i odmowę poza CI. Wynik rzeczywistego demona musi być odczytany z osobnego joba; nie utożsamiać go z syntetycznymi154 testami ani testem300 witryn/HDD. Nie zmieniano production.

## Idle supervisor — 4 grudnia 2026

Opcjonalna biblioteka uruchamia pojedynczy bounded round-robin sweep; domyślnie32 wpisy co30s, próg idle600s, oczekiwanie stop do30s. Niedawne/manual-stopped/sleeping/unknown i projekty z HTTP/SFTP/terminal/background lease są pomijane bez Docker. Controller ponownie sprawdza aktywność przed mutacją. Missed ticks są pomijane; timeout/shutdown nie anuluje przyjętego stop ani nie zwalnia jego WriterLock/slotu/budżetu.10 regresji przechodzi; pełny workspace i CI opisuje raport docs/test-results/idle-supervisor-2026-12-04.md.

Supervisor nie jest uruchomiony w executable/production. Korzysta z niezmiennego zaufanego inventory PHP: dodanie projektu wymaga kontrolowanego odświeżenia tego snapshotu. Próg600s nie jest gwarancją stop dokładnie w600. sekundzie: opóźnienie obejmuje ceil(N/batch)×interval i bounded waits. Pełny gateway i rzeczywiste leases wszystkich operacji, security inventory, DB/runtime handoff i realne Docker tests nadal są wymagane.

## PHP / network adoption checks — 4 grudnia 2026

Dodano czyste walidatory konfiguracji PHP i sieci: przypięty image/network ID, użytkownik1000:1000, read-only rootfs, CapDrop ALL/no-new-privileges, prywatne namespaces, brak devices/host portów, bezpieczne bind/tmpfs i baseline masked/readonly paths, zaufany profil AppArmor lub etykiety SELinux, rotacja logów. Restart policy musi być `no`; stare `unless-stopped` wymaga jawnego handoff, bez automatycznej zmiany danych/usług. Topologia sieci jest dokładna i uwzględnia brak endpoint śpiącego projektu.

19 nowych regresji oraz144 testy całego Rust workspace, fmt i Clippy przeszły. To syntetyczne Docker inspect, nie test izolacji kernela. Walidatory nie są jeszcze podłączone do startup executable; pełne inventory, rzeczywiste fixtures Docker/LSM, efektywne cgroups/seccomp, izolacja host gateway i wyłączny writer nadal blokują aktywację. Szczegóły: docs/test-results/runtime-configuration-2026-12-04.md.

## Immutable Docker targets — 4 grudnia 2026

BollardOperations otrzymuje niezmienny bounded registry project/owner→pełny container ID z zaufanego inventory. Inspect/start/stop adresują wyłącznie ID. Inspekcja odmawia przy zmianie ID/name/labels/state, a nieznany projekt lub obcy właściciel nie powoduje zapytania do Dockera. Cztery testy przez lokalny fake-Docker Unix socket sprawdzają rzeczywiste ścieżki Bollard i odmowy. To test protokołu, nie prawdziwego demona ani izolacji kontenerów. Pełny security inventory i przekazanie wyłącznego prawa zapisu nadal blokują aktywację.

## Docker resource profiles — 4 grudnia 2026

Dodano czysty verifier resource profile: exact project/owner/name/labels, immutable 64-hex container ID, rzeczywiste dodatnie Memory/NanoCpus/PidsLimit poniżej zaufanych ceilings, swap równy RAM oraz jednoznaczny stan. MilliCPU jest zaokrąglane w górę bez overflow. Stare projekty nie otrzymują milcząco nowych defaults; inventory musi używać faktycznych limitów.

To nie jest pełny security inventory ani aktywny writer. Nadal wymagane są sprawdzenia mountów, sieci, capabilities/seccomp, efektywnych cgroups, restart policy, kompletności listy oraz wyłączny handoff. BollardOperations używa teraz przypiętego immutable ID; nie uznaje samego resource profile za pełny security inventory. Nie włączono nowego runtime i nie zmieniono serwera.

## Korekta po CI — 4 grudnia 2026

CI `47242869771` ujawnił nową advisory GHSA-hrxw-jjj6-2g2j obejmującą także DOMPurify 3.4.18. Poprzedni wynik audytu był pomiarem w czasie, nie gwarancją braku późniejszych advisories. Sanitizer zaktualizowano do 3.5.1, a Vite do 7.3.8; verifier nadal odrzuca stare prebuilt Monaco i sprawdza emitted ESM. Naprawiono synchronizację testu przełączania modeli edytora. Pełny npm audit: 0 findings; production build i verifier przeszły. Nie wyłączono testów ani progów audytu.

## Bounded waiters — 4 grudnia 2026

- Ograniczono callerów oczekujących na start globalnie i per projekt, także duplikaty. Anulowanie nie zwalnia przyjętej pracy.
- Dodano telemetry waiterów, sane cap liczby workerów i sześć regresji bez usuwania testu50 współdzielących callerów.
- Production-browser regression odmawia sieci spoza lokalnego fixture origin.

## Zależności i rzeczywisty edytor — 4 grudnia 2026

- Monaco zachowano, zmieniając publikację na lazy ESM z lokalnymi workers i DOMPurify3.4.18; build sprawdza brak starej kopii.
- Naprawiono Ctrl+S korzystające ze starego callbacku i dodano production-browser regresję funkcji edytora.
- Dodano powtarzalny skan OSV, jawne rozróżnienie lock/aktywny graf i CI guard dla nieużywanego SQLite. Npm audit CI odrzuca moderate.
- Poprawiono stare instrukcje limitów i rozdzielono aktualny cel200+100 od historycznego300PHP.

## Static HTTP — 4 grudnia 2026

- Dodano ETag/Last-Modified, conditional304 i single-byte Range206/416 ze strumieniowaniem deskryptora.
- Backend przekazuje allowlistę nagłówków, zachowuje statusy i503/Retry-After; cookies/tokens nie trafiają do storage.
- Nowe statyczne projekty korzystają wyłącznie z trybu bez kontenera; dotychczasowe static/docker są zachowane. Dodano testy protokołu i rzeczywistego Unix socket.

## Atomowa pojemność — 4 grudnia 2026

- Dodano transakcyjne miejsca projektów 300/200/100, świeże limity właściciela, rezerwację creating i endpoint capacity.
- Uzgodniono domyślne wartości dla nowych instalacji i wspólną PostgreSQL blokadę pojemności kont dla school-email i Microsoft.
- Dodano testy PostgreSQL z konkurencyjnymi pulami oraz rejestracją dwóch kont na jedno miejsce; istniejące obrazy i prawa nie są zmieniane.

## Integracja budżetu i intent — 4 grudnia 2026

- Połączono controller z ograniczonym guard PostgreSQL i adapterem ledger dla operacji kontenerów. Token nie znika po anulowaniu i jest zwalniany po potwierdzeniu stopu.
- Dodano testy wyścigu enable/stop, zmiany intent w kolejce, odmowy zasobów/retry i integrację SQLx guard z jednorazową bazą.
- Dodano osobny PostgreSQL job CI oraz ARCHITECTURE.md dla celu 200 statycznych + 100 PHP. Nie przełączono produkcyjnego runtime.

## Rust runtime coordination — 3 grudnia 2026

- Naprawiono timer scheduler, który mógł usunąć nowe oczekujące zadanie tego samego projektu po zakończeniu poprzedniego. Dodano regresję z kontrolowanym czasem Tokio.
- Konstruktor controller wymaga WriterLock, a przyjęte operacje utrzymują go do zakończenia także po anulowaniu klienta i usunięciu uchwytów; dodano dwa testy tego zachowania.
- Połączono eksperymentalny controller z lifecycle: wymagany reconcile, unieważnianie oczekujących wake przy ręcznym stopie, ochrona leases i Unknown po awarii mutacji.
- Przyjęte stopy działają po anulowaniu klienta w ograniczonym supervisorze; dodano idle stop z progiem 600 sekund.
- Dodano 13 scenariuszy koordynacji z fake-adapterem. Moduł nie obsługuje produkcyjnego ruchu i nie jest połączony z PostgreSQL ani resource ledger.

## Kontynuacja Rust core, 2 grudnia 2026

- Dodano opcjonalny SQLx/PostgreSQL `runtime-store` z wersjonowanym stanem projektu, CAS, sprawdzaniem właściciela, blokady konta i rozjazdu starego statusu; test wykonano na oddzielnym PostgreSQL z 300 syntetycznymi projektami. Nie przełączono produkcyjnego runtime.
- Dodano kooperacyjną blokadę zapisu, wykonawczą kolejkę round-robin per właściciel z ograniczonym backlogiem i lease dla zadania w tle. Dotychczasowy broker Docker nie korzysta jeszcze z tych elementów.
- Dodano mierniki pełnej kolejki i timeoutu w prywatnym Static Service, bezpiecznie ograniczone parametry eksperymentalne i opt-in keep-alive. Poprawiono benchmark, który utrzymywał gniazda między falami. [Macierz](docs/test-results/static-queue-matrix-2026-12-02.md) wykazała, że badane 503 wynikały z pełnej kolejki.
- Panel wyjaśnia 0 MB przydziału, gdy istniejące projekty mają już przydzielony cały limit konta; nie zmieniono istniejących obrazów ani kwot produkcyjnych.

- Dodano domyślnie wyłączony wybór Rust static reader przez prywatny Unix socket, zachowując istniejące kontrole dostępu i tryb rollbacku do Python.
- Dodano bounded kolejkę odczytu, kontrolę zamontowanego ext4, test odmowy niezamontowanych katalogów, healthcheck oraz fixture test rzeczywistego procesu Rust z backendem.
- Ograniczono liczbę połączeń Unix, wielkość nagłówków i całkowity czas sesji statycznej; testy obejmują powolne i nieczytane połączenia.
- Dodano eksperymentalny read-only Rust/Bollard runtime inspector i testy etykiet/właściciela, a także atomowy ledger dla RAM/CPU i cgroups v2/PSI. Komponenty nie sterują produkcyjnym Dockerem.
- Dodano eksperymentalną maszynę stanów dla ręcznego zatrzymania, uśpienia i sesji HTTP/terminal/SFTP; integracja z rzeczywistym Dockerem i trwałym stanem pozostaje niewykonana.
- Wykonano dwa syntetyczne porównania 300 klientów w scope 4 CPU/13 GiB. Rust nadal odrzucał część szczytowej fali; wyniki i ograniczenia są w `docs/test-results/static-scope-300-2026-12-02.md`.
- Wykonano krótki 60 000-request soak Rust static; wykryto oraz zaktualizowano `url` 2.5.8 do 2.5.9 po zgłoszeniu RUSTSEC-2026-0592.

## Rust core — eksperyment, 2 grudnia 2026

- Przygotowano workspace Rust, bibliotekę bezpiecznego odczytu względem deskryptora projektu oraz eksperymentalny strumieniowy serwer Axum na prywatnym Unix socket.
- Dodano bibliotekę ograniczonej kolejki startów z deduplikacją UUID, zachowującą zajęty slot do faktycznego zakończenia operacji po rozłączeniu klienta.
- Dodano eksperymentalną bibliotekę odczytu RAM, load average i PSI CPU/I/O/memory z jawnymi progami i odmową przy braku danych; nie rezerwuje ona zasobów ani nie jest połączona z Dockerem.
- Dodano powtarzalny mikrobencz obecnego brokera i porównanie nowego odczytu. Nie wdrożono komponentów Rust ani nie zmieniono produkcyjnego API, bazy lub środowiska.

## Przygotowanie pojemności dla 300 stron PHP

- Ograniczono liczbę równoległych inspekcji Docker podczas sprawdzania rezerwacji pamięci; każdy działający kontener nadal podlega sprawdzeniu.
- Ograniczono wspólną liczbę równoległych odczytów stanu projektów na stronie administracyjnej, zachowując kolejność i format odpowiedzi.
- Dopuszczono `MAX_RUNNING` do 300 w backendzie i brokerze przy zachowaniu domyślnego limitu 60 oraz kontroli rezerwy RAM hosta. Nie potwierdza to pojemności produkcyjnej dla 300 projektów.

## Panel www, limity uczniowskie i nazwy kont, 2 grudnia 2026

- Ustawiono `www.zawertun.com` jako kanoniczny adres panelu. Caddy kieruje do niego ruch z domeny głównej i starego `host.zawertun.com`; callback Entra wskazuje nowy adres.
- Domyślne limity konfiguracji zmieniono na 5 projektów oraz 1200 MiB wspólnej przestrzeni konta i limitu pojedynczego projektu.
- Nowe konta Entra otrzymują login wyliczony z podpisanego szkolnego adresu użytkownika; w razie zajętej nazwy używany jest sufiks pochodzący z `tid` i `oid`.
- Wdrożono zmianę na serwerze: istniejące konto zachowało UUID i uprawnienia administratora, otrzymało login `O.Klufinskyi` i limit pięciu projektów. Po sprawdzonej kopii offline zmniejszono obraz ext4 istniejącego projektu do 1200 MiB bez utraty danych.
- Zweryfikowano `www` HTTP 200, przekierowania apex i starego `host` na `www`, publiczny testowy projekt HTTP 200, health wszystkich podstawowych usług oraz początkowe parametry Entra Code + PKCE.

## Administracyjne logowanie szkolne, 2 grudnia 2026

- Dodano oddzielny krok TOTP po potwierdzonym logowaniu Entra dla kont administratorów. Sama odpowiedź Microsoft nie nadaje uprawnień administracyjnych; sesja oczekuje na poprawny kod.
- Pierwsze wejście administratora przez Microsoft może skonfigurować TOTP w przeglądarce; sekrety są szyfrowane w bazie i zwracane wyłącznie w krótkiej sesji pending.
- Dodano bezpieczne kody diagnostyczne błędów OIDC bez logowania tokenów, kodów autoryzacji ani opisów odpowiedzi zawierających dane.
- Test integracyjny na odizolowanym PostgreSQL sprawdza blokadę dostępu przed TOTP i przyznanie sesji administratora po enrollmencie. TypeScript, OIDC/TOTP i build frontend przechodzą.

## Odbiór Ubuntu Server 26.04, 2 grudnia 2026

- Przygotowano izolowany stos Docker CE 29.10.1 / Compose V2 2.40.3 na serwerze. Włączono cgroups v2, AppArmor i ograniczenie ruchu kontenerów; nie otwierano portów publicznych i nie zmieniano Cloudflare/DNS.
- Poprawiono host `INPUT` guard, aby odpowiedzi na połączenia do loopback-publikowanych portów SFTP przechodziły, zachowując blokadę nowych połączeń kontener → host.
- Rzeczywisty przebieg integracyjny Ubuntu przeszedł 25/25 scenariuszy, w tym testy multi-user, izolację baz/projektów, limity CPU/RAM/PID/dysku, terminal, SFTP i usuwanie konta. Szczyt backendu przy transferze 20 MiB wyniósł 284 MiB.
- Testowe konta, projekty, loop-mounty, sieci, kontenery i wolumeny zostały usunięte po odbiorze. Raport szczegółowy znajduje się w `docs/test-results/ubuntu-server-integration-2026-12-02.md`.
- Stary stan aplikacji i Telegrama pozostaje w kopii awaryjnej root-only na serwerze. Nową aplikację uruchomiono przez systemd i włączono autostart. Po poleceniu operatora aktywowano `AUTH_MODE=microsoft` z rejestracją zamkniętą; client secret zapisano w root-only `.env` mode 0600.
- Po autoryzacji operatora uruchomiono istniejący Tunnel `zawertun-host`. Zachowano cztery rekordy DNS. Poprawiono originy Tunnel z `127.0.0.1:80` (niedostępnego z kontenera cloudflared) na `caddy:80` w wspólnej sieci Compose; publiczny panel i phpMyAdmin zwróciły HTTP 200.
- Pierwsza próba Microsoft OIDC ujawniła brak callback URI w rejestracji Entra (AADSTS50011). Poprawa wymaga właściciela aplikacji/administratora Entra; logowanie uczniów nie jest jeszcze odbierane.

## Przygotowanie 1.0 — gałąź production-ready, 1 grudnia 2026

### Logowanie szkolne

- Dodano Microsoft Entra ID OIDC z Authorization Code, PKCE S256, state i nonce.
- Dodano sprawdzanie podpisu, issuer, audience, terminu ważności, szkolnego tenanta, członkostwa i opcjonalnej grupy.
- Tożsamość tid/oid tworzy konto użytkownika lub wiąże istniejące konto po potwierdzeniu lokalnego hasła.
- Zamknięto publiczną rejestrację. Alternatywny tryb przyjmuje wyłącznie szkolne skrzynki i wymaga potwierdzenia.
- Dodano osobny awaryjny login administratora z TOTP, odzyskiwanie lokalnego hasła i odwoływanie sesji.

### Zmiana zakresu na żądanie operatora

- Usunięto czat prywatny i grupowy, połączenia audio, sygnalizację, Web Push, nawigację oraz powiązane zależności.
- Zachowano pomoc techniczną. Historyczne dane czatu pozostają w istniejących bazach bez aktywnego API. Nowa instalacja nie tworzy tabel czatu.
- Dodano test zachowania historycznych danych i braku wycofanych endpointów.

### Stabilność

- Naprawiono ponowne montowanie obrazów.
- Dodano rollback tworzenia projektów i wznowienie usuwania niekompletnego środowiska po restarcie.
- Nowe projekty PHP używają zaimplementowanych kontenerów.
- Uzgodniono podział quota oraz rozdzielono aktywne obrazy i archiwa.
- Nowe obrazy rezerwują miejsce fizyczne.
- Uzupełniono generator sekretów i walidację limitów.

### Bezpieczeństwo i interfejs

- Wydzielono broker Docker z pełną walidacją szablonów, ograniczoną kolejką i kontrolą wolnej pamięci.
- Dodano limity uploadów przed parsowaniem, timeout odbioru i ograniczony monitoring częściowych awarii.
- Dodano publiczny status, zgłoszenia nadużyć i ich panel administracyjny oraz szkic informacji o prywatności do weryfikacji prawnej.
- Ujednolicono polskie komunikaty błędów i prezentację quota.
- Ograniczono równoległe operacje Argon2 bez osłabiania istniejących hashy.
- Rozdzielono odczyt plików na UTF-8 i base64, unikając dwóch dużych kopii. Edytor obsługuje do 2 MiB, transfer binarny do 20 MiB. Klient API używa `format=base64` do pobierania.
- Pomiary w AlmaLinux VM wykazały, że backend 256 MiB nie mieści jednoczesnego zapisu/odczytu 20 MiB. Limit podniesiono do 384 MiB; pełny scenariusz przeszedł przy szczycie 338 MiB bez restartu lub OOM.
- Naprawiono nazwy wolumenów kluczy SFTP i dodano kontrolę historycznych współdzielonych montowań przed migracją.
- Terminal projektu działa jako UID/GID 1000, a kontener projektu nie otrzymuje dodatkowych capabilities.
- Dodano budżet archiwów na właściciela i bezpieczne usuwanie wyłącznie jego najstarszych archiwów; stare markery bez właściciela pozostają do przeglądu.
- Brak publikowanego portu SFTP nie zapisuje już `NaN`. Próba Alma wykazała ograniczenie sieci `Internal=true`; dedykowany bridge zachowuje loopback bind, wyłączone ICC i filtr nft. Pełny roundtrip Alma zakończył się powodzeniem.
- Kopia MariaDB eksportuje tylko schematy projektów, omijając systemową schemę `mysql`, aby nie nadpisać haseł i healthcheck na celu. Przy odtworzeniu tenant-użytkownicy otrzymują poprzednie sekrety z zaszyfrowanych rekordów PostgreSQL, ograniczone granty i limity połączeń/zapytań. Pełny roundtrip po tej zmianie jest jeszcze do wykonania.
- Net2ftp pozostaje wyłączone w konfiguracji produkcyjnej do odbioru izolowanych sesji i CSRF. Nie osłabiono sandbox. Menedżer plików i natywne SFTP pozostają dostępne.
- Dodano powtarzalne scenariusze przeglądarkowe, obejmujące także zachowaną pomoc i usunięty komunikator.

### Utrzymanie

- Dodano CI i testy PostgreSQL dla logowania, wsparcia, wycofanych funkcji i zgłoszeń nadużyć.
- Zaktualizowano zależności backendu, Monaco i DOMPurify.
- Dodano opcję restic, dłuższą retencję lokalną i narzędzia migracji Alma/Rocky.
- Usunięto 37 identycznych kopii źródeł z backups, zachowując historię i unikalne snapshoty.
- Zachowano wcześniejszy STATUS jako dokument historyczny.

Status wydania i ograniczenia są śledzone w STATUS oraz ROADMAP.

## 2026-12-14 — quota configuration planning and confirmed reconciliation

CI 48991922139 at eb940e7 completed 20/20 successfully, including the
PostgreSQL quota reconciliation fixture and real ext4 reverse crash/resume lab.
Rollback preserved both images, exact source manifest and the migration fence.
Added a pure bounded configuration planner for account 512 MiB / platform
163840 MiB. Non-target environment bytes and secrets remain unchanged; plan
repr/errors exclude raw configuration. Legacy omitted disk reserve remains
5120 MiB with explicit provenance flags; mismatched effective reserves fail.
Ten planner tests passed locally. No configuration application, fence removal,
service activation or production changes. Remaining: protected config publication,
unallocated-owner reservations, coherent maintenance orchestration and finalizer.


## 2026-12-14 — unallocated owner reservation reconciliation (CI pending)

Added a separate version-2 offline PostgreSQL plan/API for owners with no root
pool and no projects. It requires exact bounded root absence evidence tied to
owner, transaction, source quota and source config SHA; this supplied evidence
is not independently attested by SQL. No synthetic empty manifest is created.
Existing version-1 allocated-owner plans stay compatible. Shared full-set CAS,
short locked transactions, distinct append-only audit markers and rollback
preserve terminal history. Active request project links or any new project
refuse migration. Local TypeScript and malformed-evidence unit test passed;
extended concurrent PostgreSQL fixture awaits CI. No production changes.


## 2026-12-14 — all-owner cutover consistency gate (CI pending)

Added a pure bounded validator comparing complete caller-supplied root and DB
owner inventories against a recomputed configuration plan. Exact user/project
sets, binding UIDs, generations, target quotas and approved reservations must
agree. Already-512 owners use explicit unchanged variants without fabricated
mutation IDs. Physical admission counts each allocated pool or unallocated owner
with approved reservations once, not every project/request. Mixed old pools,
stale quotas, mismatched absence evidence and over-budget reservations refuse.
Twenty config/cutover unit tests passed; backend regression suite 200/200 passed.
The result always states readiness=false and attestation_verified=false. Input
completeness/freshness and supplied plan hashes are not independently proven.
Current single-owner intent cannot orchestrate multi-owner global cutover; a
batch-wide fenced protocol and protected config publication remain required.
No production changes; server is temporarily powered off by the user.


## 2026-12-14 — Apple-inspired workspace and dot-matrix headings

Implemented the user's visual references as a graphite workspace with rounded
panels, a separate desktop shortcut rail, sidebar profile, restrained shadows and
light/dark themes. Existing API-backed capacity, projects, tools, support, admin
navigation and account controls remain. Mobile uses the existing full drawer;
keyboard navigation, responsive fit and contrast checks pass in both themes.
Dot-matrix headings use bundled OFL Doto Latin/Latin-Extended WOFF2 (~9 KiB),
with optional locally installed NDot 55. Original proprietary Ndot is not shipped;
body text retains system fonts. No external font requests or new dependencies.
Only desktop sidebar has bounded blur, with reduced-transparency/forced-colors
support. Production server is powered off and was not modified.


## Batch quota journal

One protected pending file now holds up to 512 pool intents. Every owner must
finish copy verification before publication starts. Only one owner can be
publishing or rolling back at a time. Reverse recovery prevents further forward
transitions. The original single-owner format remains available and rejects
batch records. No operation here removes the maintenance marker.

38 local quota tests passed. The two-owner test interrupts publication of the
second image and rolls both owners back using small files with mocked authority.
The hosted fixture adds a child-process exit with 300 journal records. That
count measures metadata handling only. SQL and config activation, independent
inventory checks and final service recovery still require integration.

## Offline configuration and SQL recovery

Added resumable quota configuration activation and reversal. PostgreSQL
can now reconcile a uniform quota reduction in one transaction, including
approved reservations. A stale plan aborts the entire batch.

## Mixed quota migration and capacity testing

- Preserve existing 512 MiB pools during larger pool reductions and rollback.
- Limit concurrent runtime activity per owner across projects.
- Add mixed site waves, per-domain response verification and optional sustained
  traffic with a bounded latency histogram and VM pressure samples.

## Backend and runtime integration

- Add a private activity client and test its Unix protocol against Axum.
- Bound terminal setup and reauthorization, preserve split UTF-8 output and
  coalesce resize requests. Verify normal shell exit in the hosted Docker lab.

## 2026-12-15

- Fixed rollback after interrupted quota activation and automated private journal capture.
- Added a disposable MariaDB dump, restart, restore and cross-schema access check.
- Shared tenant grants and query limits between provisioning and restoration. A failed
  CREATE USER no longer triggers deletion of a pre-existing account.
