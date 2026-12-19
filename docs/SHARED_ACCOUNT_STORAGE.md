## Filesystem rollback and database phase — CI acceptance

`Publication.rollback()` records rolling_back intent before reverse mutations.
It retains the candidate, restores the old image with no-overwrite rename and
restores the original manifest bytes through a fsynced temporary. Resume handles
candidate_active→candidate_retained→source_active→original_manifest_restored;
rolled_back intent requires the complete original inventory. Repeated rollback
is idempotent and fenced. Forward publish rejects reverse phases. Unknown or
partially written artifacts are not deleted/repaired automatically.

The hosted fixture now abruptly exits after each reverse image rename and old
manifest replacement, resumes from fresh processes and verifies both real ext4
copies. CI 48991922139 at eb940e7 passed all 20 jobs, including the real
reverse crash/resume lab and PostgreSQL reconciliation fixture. Local 34 quota
tests also pass. This rollback changes
no PostgreSQL rows or application/root policy settings and starts no services.

`apps/backend/src/accountQuotaReconcile.ts` is an offline pure SQL library. It
plans exact UUID/binding/generation/quota state from a supplied compact root
manifest, captures only necessary owner/project/request CAS fields, and hashes
its bounded plan. No auth secrets, emails, request prose or keys enter the plan.
Caller must protect/fsync the external plan and independently attest root state.
Apply and rollback use advisory lock1539869220 directly, without expiring other
requests. Only project storage_mb and approved reservation amounts change;
terminal history, roles, domains, SFTP metadata, project UUIDs and statuses stay.
Append-only apply/rollback audit UUID/hash markers provide lost-commit replay.
Any stale inventory, status, quota, timestamp or marker collision refuses changes.

The current root offline guard forbids every Docker container, including PG.
Therefore orchestration must phase all-Docker-off filesystem work separately
from PostgreSQL-only maintenance, never weakening root publication guards.
Backend/runtime/tunnel must remain stopped and the fence stays throughout.
Global USER_STORAGE_MB cutover must be uniform or use a separately verified
per-owner resolver. Owners without an allocated root pool but with approved
reservations use the separate version-2 absence-attested PostgreSQL API; do not
invent root manifests. This checks supplied evidence and empty SQL project sets,
not filesystem absence independently. See the offline SQL and configuration sequence below for the separate
activation and finalization libraries. Production orchestration is pending.

## Fenced image publication — experimental library

`scripts/account_quota_publication.py` provides `Publication(base)` as an offline
library, not an operator command. It takes the existing private global backup
lock before the journal's service/writer locks, then checks broker, Docker and
native reader inactivity. It refuses any associated loop mapping for source,
candidate or retained images and never unmounts/detaches anything. Known-service
checks do not prove all possible process/namespace quiescence.

Names derive from validated owner/transaction UUIDs inside protected
`account-images` and `account-meta` directories. Source/candidate size and full
SHA256 are checked against intent; the original raw manifest hash, ready binding
UIDs and generation/quota are validated. The new manifest preserves all bindings
and changes only quota/generation. Hash checks are not independent ext4/content
attestation: the caller must already have verified the shrunk filesystem.

Publication durably sets publishing intent, retains the original raw manifest,
renames the old image to a retained path with RENAME_NOREPLACE, installs the
candidate without overwrite and atomically replaces the manifest. Each rename
has a directory durability barrier. Resume recognizes only unambiguous exact
file/hash states and re-fsyncs observed files/directories before advancing the
journal, covering process exit between a rename and its fsync. Published intent
is accepted only with the complete expected inventory; a repeated call verifies
and leaves the fence in place.

There is no resize, deletion, finalizer, service startup or DB/config
migration here. Filesystem-only rollback is described above. Database quota rows and explicit installation policy still need
coordinated maintenance and recovery before consumers can restart. There is no
public endpoint/production CLI and no automatic use by the installed broker.
The original image/manifest are always retained; no space is freed automatically.

The hosted fixture extends the real copy/shrink lab. It creates only private
images and a missing root-private coordination lock on the disposable runner,
never overwriting/unlinking an existing global lock. Three child exits test old
image rename, candidate rename and manifest replacement; new and retained ext4
images are verified read-only. CI48990428728 atcbc18c1 passed19/19; report:
`test-results/quota-publication-2026-12-12.md`. Local9publication unit
tests cover crash-state resume, no-overwrite, inconsistent hash/size/bindings,
attached loops, guard failures and directory barriers before published intent.

### Publication recovery matrix

| Observed state | Active image | Candidate | Retained image | Active manifest |
| --- | --- | --- | --- | --- |
| prepared | source hash | candidate hash | absent | original raw hash |
| old_retained | absent | candidate hash | source hash | original raw hash |
| candidate_active | candidate hash | absent | source hash | original raw hash |
| manifest_published | candidate hash | absent | source hash | derived generation/quota |

Only publishing intent may resume all four states; verified requires prepared,
and published requires the complete final inventory. Each non-prepared state
also requires a valid retained original manifest. Other combinations fail closed.
A partial retained-manifest or staging-file write is not automatically discarded
or repaired: preserve the fence and investigate independently. Process-crash
fixtures are not power-loss recovery tests or proof of arbitrary namespace
quiescence. Even the final row remains fenced until DB/config and an operational
rollback/finalizer have been verified separately.

## Durable quota intent — experimental library

`scripts/account_quota_journal.py` stores a distinct `account-quota-copy-v1`
intent behind the existing `.account-migration.pending` broker fence. It owns
existing private service/writer locks and a protected root directory FD. Begin
cannot overwrite an existing legacy/new intent. Records contain no caller paths:
transaction, owner, old/new generations, source/target quotas and SHA256 hashes
of source image, source manifest and verified candidate. The hashes are supplied
by trusted callers; this library does not independently attest image contents.

Transitions require matching transaction/old generation/phase and proceed only
copying→verified→publishing→published. Each write fsyncs file and directory;
replacement is atomic. An interrupted temporary file blocks further access and
is never removed automatically. Abort is allowed only before publishing and
retains the fence. Publication alone never releases the fence. The separate quota_finalize
module requires complete offline evidence. The old legacy migrator rejects this new format without changes.

Phase names describe caller intent, not proof of actual mount/image replacement.
There is no production resizer, image publication or recovery command here.
A future caller must establish complete offline quiescence, serialize with the
existing `/run/zawertun-backup.lock`, verify hashes/inventory and handle all
interrupted filesystem/configuration states before removing a fence. Existing
service/writer locks alone do not prove consumer or namespace quiescence.

Backup capture now repeats its migration-fence check under the writer lock;
this closes check/wait/lock capture races. It does not by itself serialize all
backup shell service stop/resume actions against a future migrator.

The hosted ext4 lab now creates intent in a process that exits abruptly,
reopens it in another process, verifies candidate-state persistence, and requires
partial replacement inspection to fail while retaining the fence. CI48989261712
at81b8f4f passed19/19. See `test-results/quota-journal-2026-12-12.md`.
Local11journal unit tests plus1capture-race and3geometry tests passed.

## Copy-only shrink lab — CI experiment

`tests/account_pool_shrink_lab.py` operates only in an explicitly opted-in
GitHub-hosted disposable root lab, never on a workstation or production path.
It streams a full1200MiB image copy, fsyncs and hashes it, checks the unmounted
copy with e2fsck, runs resize2fs512M without forcing safety checks, validates
actual geometry, then truncates only the copy. A second fsck and read-only
mount validate files and metadata; the unchanged original provides a read-only
rollback check. A separate oversized fixture must refuse shrink.

This follows the upstream [resize2fs manual](https://kernel.googlesource.com/pub/scm/fs/ext2/e2fsprogs/+/refs/heads/master/resize/resize2fs.8.in): shrink the unmounted filesystem before its backing storage.
Minimum-size estimates are not proof, and an undo file is not crash recovery.
The original image SHA256 must remain unchanged after read-only/no-replay checks.
Project UUID paths are preserved; individual inode numbers are not guaranteed.

Three local geometry parser tests pass. Real mounted lab CI48988424910 at20dd9b2
passed19/19, including shrink, retained-source hash, read-only rollback and
oversized refusal. Report: `test-results/account-pool-shrink-2026-12-12.md`.
This adds no production resize command, commit/publication protocol or automatic
quota change. Existing1200MiB accounts remain untouched.

## Offline ocena zmniejszenia kwoty

`scripts/assess_account_quota.py` sprawdza wyłącznie warunki wstępne. Nie tworzy
plików blokad, dziennika migracji ani obrazu; nie zmienia konfiguracji i nie
uruchamia fsck/resize2fs. Wymaga roota, istniejących prywatnych blokad brokera
oraz account writer, odtworzonych i poprawnych mountów, zatrzymanego brokera,
kontenerów i native Rust reader. Nie zatrzymuje ich samodzielnie.

Po przygotowaniu kontrolowanego okna maintenance operator może wykonać:

```bash
python3 scripts/assess_account_quota.py \
  --base /opt/zawertun-host/data --owner 'UUID_KONTA' \
  --target-mib 512 --host-reserve-mib 5120 --offline-maintenance-approved
```

`--host-reserve-mib` musi odpowiadać zainstalowanej polityce root (minimum 5120).
Narzędzie nie wczytuje sekretów ani całego `.env`. Wynik nie zawiera nazw plików
użytkownika. Wymaga wolnego miejsca na dwie dodatkowe kopie pełnego źródłowego
obrazu i rezerwę, lecz nie potwierdza istnienia ani integralności backupu.
Kopia na tym samym dysku nie jest niezależnym zabezpieczeniem awaryjnym.

Wynik zawsze ma `ready_for_migration: false`. Użyte bloki mniejsze od 512 MiB
nie dowodzą możliwości shrink: pozostają layout ext4, inode, headroom i inne
procesy lub mount namespaces. Nie gwarantujemy zachowania numerów inode przy
resize2fs. Następny etap musi pracować na kopii, zweryfikować drzewa wszystkich
projektów, UID/GID, xattrs i relacje hardlink, opublikować nową generację oraz
mieć trwały journal i sprawdzony rollback. Istniejący migrator legacy nie służy
do zmniejszania współdzielonych pul. Nie uruchomiono tej procedury w produkcji.

## Aktualny cel konta — 2026-12-16

Konto otrzymuje **512 MiB łącznie dla maksymalnie dwóch projektów**, bez równych
podziałów. Jawne ustawienia istniejącej instalacji i rzeczywiste obrazy nie są
automatycznie zmniejszane. Zmiana USER_STORAGE_MB nie jest migracją ext4;
niezgodność przydziału nadal blokuje operację zamiast modyfikować dane.
Migracja istniejących kont wymaga kopii, sprawdzenia zajętości i odtworzenia
na nowej pojemności w kontrolowanym trybie offline z weryfikacją i rollback.
W trybie account efektywnym limitem jest USER_STORAGE_MB. Dawny wpis
PROJECT_STORAGE_MB pozostaje ustawieniem dla trybu project.
Starsze wersje API w trybie account przekazują tę wartość bezpośrednio
do panelu. Nowy plan migracji ogranicza istniejący wpis w docelowym
pliku .env do 512 MiB. Zachowuje niższy limit i nie dodaje pola do
polityki brokera. Wycofanie odtwarza źródłową wartość. Nie zmieniaj wersji
narzędzi w trakcie rozpoczętej migracji ze sporządzonym snapshotem.
Po przełączeniu odtwórz kontener backend z nową konfiguracją przez
Compose. Sam restart zachowuje stare zmienne. Przed przywróceniem
ruchu sprawdź wartości MAX_PROJECTS, USER_STORAGE_MB, PROJECT_STORAGE_MB
w nowym procesie i potwierdź zgodność z quota-status.
Poniższe sekcje 1200 MiB opisują wcześniejszą politykę i jej odbiór.

## Root disk budget — 2026-12-12

`PLATFORM_STORAGE_MB=163840` (160 GiB) and `HOST_DISK_RESERVE_MB=5120`
(5 GiB) are the current binary-MiB defaults. Existing explicit values remain valid. The root policy generator copies only allowlisted
nonsecret settings to `/etc/zawertun-storage-policy.env`; the broker never sources
the application .env. Missing keys use current defaults; back up the existing root policy before regenerating it.
Values must be canonical decimal integers; platform budget is 64..1048576 MiB,
host reserve 5120..1048576 MiB. The generated user quota must fit the budget.
Budget is an admission ceiling, not provisioned capacity: actual free-space,
preallocation and filesystem quota checks remain in force. Install/update the
complete scripts directory, including `storage_policy.py`, before restarting the
broker through the normal maintenance procedure. Restore the previous policy
and script revision together for rollback. This change has not raised production
limits or certified 300-site capacity. See `CAPACITY_300_FINDINGS_2026-12-12.md`.

# Stan aktualny — 2026-12-09

Tryb account wdrożono na obsługiwanej jednoprojektowej instalacji po zielonym
CI19/19. Poniższe sekcje prototypu zachowują historię etapów; bieżący raport:
`docs/test-results/deployment-2026-12-09-shared-storage.md`.

# Wspólny dysk konta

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

## Integracja i warunki aktywacji (2026-12-09)

Backend i UI obsługują `STORAGE_MODE=account` jako opt-in. `/api/account/storage`
zwraca jeden świeży agregat; współpracownik nie otrzymuje agregatu cudzego konta.
Każda operacja projektu bierze właściciela z PostgreSQL. Quota w wierszu projektu
jest wskaźnikiem limitu wspólnego konta, a nie osobną rezerwacją1200MiB.
Dotychczasowy tryb `project` zachowuje stare zachowanie. Zmiana flagi bez migracji
nie jest metodą naprawy; handshake backend/broker odrzuca różne polityki.

`scripts/migrate_shared_account.py` obsługuje wyłącznie instalację z jednym
legacy obrazem i projektem. Nie formatuje ani nie zmienia rozmiaru obrazu.
Przy większej instalacji odmawia pracy: potrzebny jest odrębny migrator z
pełnym manifestem właścicieli. Aktualne wsparcie backup formatu account obejmuje
64–4096MiB na konto. Pojemność ext4 dostępna dla plików jest mniejsza od rozmiaru
obrazu o metadane filesystemu; UI pokazuje także rzeczywiście dostępne miejsce.

Procedura operatora dla obsługiwanej instalacji:

1. Zweryfikować kopię legacy (`backup.sh --migration`) oraz kopię kodu, `.env`,
   jednostek systemd i starych obrazów aplikacji. Dane i sekrety pozostają root0600.
2. Zbudować kandydackie backend/frontend i uzyskać zielone CI, w tym rzeczywisty
   `shared_account_migration_lab.py` i `shared_backup_roundtrip.py`.
3. Zatrzymać platformę i wszystkie kontenery, następnie storage broker.
   Docker zależy od broker; nie wywoływać `docker ps` przy zatrzymanym Docker,
   bo socket activation może go uruchomić. Migrator sprawdza wtedy `ctr -n moby
   tasks list -q` i aktywne scopes. Sam broker i migrator współdzielą flock.
4. Uruchomić `prepare --base /opt/zawertun-host/data --owner UUID --project UUID
   --quota-mib 1200 --offline-maintenance-approved`. Journal
   `.account-migration.pending` blokuje uruchomienie broker i zwykły dostęp.
   Zachowywane są pliki, inode/hardlink, UUID, UID, tryb, rootmtime i xattr;
   istniejący obraz przenosi się, a katalog projektu dostaje bind mount.
5. Przygotować zgodną konfigurację aplikacji i root policy (account/1200/5).
   `configure-storage-policy.py` zapisuje wyłącznie niesekretne trzy ustawienia,
   nigdy cały `.env` w systemd. Wykonać `systemctl daemon-reload`.
6. `commit` ponownie sprawdza fingerprint przed zdjęciem fence; dopiero potem
   uruchomić broker, Docker i zgodne obrazy aplikacji. UUID/projekty/bazy/OIDC
   nie wymagają zmiany. Sprawdzić zdrowie i istniejącą stronę publiczną.
7. Wykonać i zweryfikować nową kopię account. Sprawdzić odtworzenie w osobnym
   pustym środowisku przed ogłoszeniem pełnej gotowości disaster recovery.

Przed commit/publikacją `rollback` odtwarza legacy strukturę w tym samym obrazie
po sprawdzeniu fingerprint. Kolizja lub niepewny stan pozostawia dane i journal;
nie stosuje się lazy umount, automatycznego kasowania ani nadpisania plików.
Po publikacji nowych zapisów nie wolno cofać flagi ani automatycznie podmieniać
obrazu starą kopią. Wymagany jest kontrolowany rollback uwzględniający nowe dane.

Kopia account ma oddzielny `account-storage.tar.gz` z obrazami kont, prywatnymi
manifestami i prywatnymi snapshotami usuniętych projektów. Snapshot usuniętego
projektu zawiera cały filesystem konta i nigdy nie jest udostępniany uczniowi
jako archiwum pojedynczego projektu. Parser odrzuca mixed legacy/account,
linki/traversal, pending states, drift właściciela/quota i niezgodne SHA-256.
`restore-migration.sh` jest operacją wyłącznie na pustym celu; odtwarza świeży
broker i weryfikuje bind mounts przed uruchomieniem runtime.

## Configuration planning — 14 December 2026

`quota_config_plan.plan_quota_config(old_env, old_root_policy)` is a pure
byte-preserving environment planner. It changes only account quota to 512 MiB
and platform budget to 163840 MiB; non-target environment bytes stay intact.
It renders the bounded nonsecret root policy separately. Secret-bearing raw
bytes are excluded from repr and errors, but the returned object must still be
protected as a secret. No file is written and no process configuration changes.

Both sources must explicitly select account mode and the same old account
quota. Effective project/reserve settings must agree. Legacy omitted reserve
means 5120 MiB; provenance records which source omitted it. If both old platform
limits are absent, the old running budget remains unknown. A single explicit
platform limit is refused instead of guessing the other process's historical
default. Ambiguous multiline syntax, duplicate policy keys and unsupported
control characters are refused before transformation.

This planner is not migration admission: a global quota switch while any
allocated pool or approved reservation remains at 1200 MiB is unsafe. Complete
root inventory, PostgreSQL CAS plans, protected configuration publication and
verified operational rollback are required before consumers can resume.

## Batch consistency gate

`quota_cutover_plan.validate_cutover(config_plan, root_json, db_json)` compares
bounded caller-supplied inventories for all registered user IDs. Config bytes
and hashes are recomputed, not trusted from a supplied dataclass. Exact owner
sets and root/SQL project UUIDs, UIDs, generations and target quotas must agree.
Unallocated owners require the explicit absence format used by the version-2
PostgreSQL helper; approved reservations must also use the target quota.

The active platform commitment counts one target pool per allocated owner and
one target reservation per unallocated owner with approvals. Multiple projects
or approvals of one owner do not multiply its shared account quota. Separate
retained images, archives, backups and staging need independent disk budgeting.
Unchanged owners are explicit and cannot invent SQL mutation IDs.

This only proves declared data consistency. It cannot verify freshness, root
filesystem evidence, actual SQL commit, plan authorization or a caller's
complete=true assertion. Output always has readiness=false and
attestation_verified=false. Use the batch journal below to keep the maintenance marker in place across owners.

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


## Offline configuration recovery

Call quota_config_snapshot.capture with a separate private root directory,
migration UUID, environment and policy paths, and both reviewed source hashes.
The snapshot retains the exact source bytes and both derived files. It writes
the completion record after syncing all four files and their directory.
Persist the returned digest independently. Calling recover with that digest
recomputes the plan and verifies both target files before returning it. Preserve
any partial directory for investigation. Recovery never replaces live files.

## Offline SQL and configuration sequence

Use the separate phase commands below. The Ubuntu PostgreSQL kit is
documented at the end of this guide. There is no unattended production command. Keep service startup inhibited throughout all phases,
including after a reboot. The storage marker alone cannot stop database writers.

1. With consumers stopped, preserve an independently verified backup, the
   configuration snapshot keyed by batch UUID, its digest, and the original
   owner plans. Store all evidence outside user storage. Use the same reviewed
   source configuration hash throughout.
2. With Docker and the native reader stopped, publish independently verified
   candidate images under one BatchJournal. Keep all source images and manifests.
3. In PostgreSQL-only maintenance, call reconcileQuotaBatch with the full set
   of mutation plans and direction apply. Include the snapshots returned by
   inspectExistingPool as the fifth argument for allocated owners already at
   512 MiB. Keep these snapshots for retries and rollback. Matching owners
   are locked and verified without updates or audit IDs. All changing owners
   must share a source quota above 512 MiB. At least one allocated pool must
   shrink. Each registered owner must appear exactly once. The transaction locks the four affected
   tables against writes and validates the owner set before applying changes.
   Save the returned dbJson bytes durably. A lost commit acknowledgement can
   be replayed with the identical plans. Never regenerate transaction IDs.
4. Stop PostgreSQL again. For a new batch, call
   `quota_config_activation.collect_root(base, batch_id, snapshots, digest, db_json, absence_json)`.
   Supply the committed DB summary bytes and a JSON object encoded as bytes
   with each unallocated owner UUID mapped to its original absence string.
   Use `b'{}'` only when every account has a pool. This checks the batch,
   names and manifests under the publication locks. It cannot certify SQL
   freshness or file contents. Save the returned bytes privately. Existing
   receipts require the original inventory bytes, including their formatting.
   Supply those bytes and the committed dbJson to quota_config_activation.activate. The function checks
   each batch member, active and retained images, manifests, and policy snapshot.
   It pins the evidence with a digest before replacing the environment and
   then the broker policy. Every replacement has a directory sync barrier.
   Resume with identical evidence. Unexpected files or stale bytes block progress.
5. After successful activation, while all services are stopped, call
   `quota_retention.relocate(base, batch_id, snapshots, digest, root_json, db_json)`
   using the saved bytes. The images and manifests needed for rollback move
   to the private directory `data/.quota-retained-<batch_id>`. Keep this
   directory on the same filesystem. The operation never copies over existing
   files. Repeating the same call resumes a partially completed move. Original
   images still consume disk space. Keep an independent backup as well.
6. If relocation started, call the same function with `restore=True` to
   return retained originals to the publication paths before configuration
   rollback. An interruption can leave only an ordered prefix of the files in
   retention. Replay with the saved inventory bytes, never regenerate them.
   For rollback after activation started, pass rollback=True to activate with the saved
   evidence before reversing any image. This restores policy first, then the
   original environment. Next reverse SQL in PostgreSQL-only maintenance using
   the same plans. Stop PostgreSQL before reversing the image publications.
   If a phase never started, verify its original state before skipping it.
7. For a fully applied and subsequently reversed batch, after every image is
   rolled back, call `relocate(..., rolled_back=True)` with the original forward
   evidence. This retains the unused smaller images and duplicate manifests,
   leaving restored originals in the active paths. It requires all four
   configuration receipts. An incomplete forward activation needs separate
   recovery. These calls do not verify a live SQL server or allow restarts.

The files may temporarily disagree between renames. No process may consume
them during that interval. Interrupted staging with unexpected bytes requires
manual inspection. Never manually remove the storage marker.

### Zamknięcie migracji po weryfikacji

W ostatniej fazie z uruchomionym wyłącznie PostgreSQL wywołaj
`verifyQuotaBatch(sql, plans, sourceConfigSha256, direction, batchId, originalDbJson, existing)`
z modułu accountQuotaReconcile. Kierunek to apply lub rollback. W obu
kierunkach użyj pierwotnego dbJson z zatwierdzenia zmian. Weryfikacja sprawdza
pełną listę właścicieli, przydziały, rezerwacje i wpisy audytowe. Brakująca
operacja nie zostanie wykonana przez weryfikator. Zachowaj wynik w prywatnym
katalogu operatora. Jest to suma kontrolna powiązana z transakcją. Nie jest
podpisem ani gwarancją aktualności stanu SQL. Źródłem musi być zaufany proces
w tej samej sesji serwisowej. Jeśli wznowiono zapisy, powtórz kontrolę.

Po sprawdzeniu niezależnej kopii i zatrzymaniu wszystkich usług, w tym
PostgreSQL i Docker, można połączyć retencję i zamknięcie w jednym przebiegu.
W katalogu operatora (root, 0700) obok migawki `quota-<batch>` zachowaj
pliki root 0600. Zapisz je trwale wraz z katalogiem (fsync).

- `root-inventory.json` zawiera dokładne bajty wyniku collect_root.
- `db-summary.json` zawiera dokładne bajty originalDbJson.
- `journal-<direction>.json` tworzy polecenie `capture` z końcowego `.account-migration.pending`.
- `sql-<direction>.sha256` zawiera świeży wynik verifyQuotaBatch.

Ustaw direction na apply albo rollback zgodnie z zakończonym etapem.
Użyj wcześniej sprawdzonej sumy migawki. Polecenia dotyczą wyłącznie
`/opt/zawertun-host/data`. Uruchom je z zaufanego katalogu instalacji.

```sh
sudo python3 -B scripts/quota_close.py capture "$batch" "$direction" "$evidence" --snapshot-sha256 "$digest"
# Po wyniku captured_fenced
sudo python3 -B scripts/quota_close.py check "$batch" "$direction" "$evidence" --snapshot-sha256 "$digest"
# Dopiero po wyniku checked_fenced i potwierdzeniu izolacji
sudo python3 -B scripts/quota_close.py commit "$batch" "$direction" "$evidence" --snapshot-sha256 "$digest"
# Po utracie odpowiedzi
sudo python3 -B scripts/quota_close.py status "$batch" "$direction" "$evidence"
```

Capture sprawdza dowód SQL, konfigurację i obrazy pod blokadą migracji.
Zapisuje dziennik atomowo i odmawia nadpisania innej kopii. Po awarii
przed zamknięciem można powtórzyć capture. Jeżeli proces zakończył się
podczas commit, najpierw sprawdź status.

Po przerwaniu aktywacji między zmianami plików konfiguracji można
wykonać rollback bez kończenia aktywacji. Narzędzie zapisuje .interrupted
zamiast .applied. Oba warianty wymagają zgodnych potwierdzeń .begin,
.reverse i .restored oraz weryfikacji SQL. Nie twórz tych plików ręcznie.

Check pozostawia blokadę migracji. Commit ponownie sprawdza dane, kończy
przenoszenie pozostałych kopii i archiwizuje dziennik pod wspólną blokadą.
Status porównuje jedynie dziennik. Wynik archived oznacza zakończenie
operacji w dzienniku. Stan usług i aktualność SQL sprawdź osobno.
Po wyniku pending ponów weryfikację przed wznowieniem commit.
Jeśli retencję ukończono osobno, można też użyć biblioteki
`quota_finalize.finalize(base, batch_id, snapshots, digest, root_json, db_json, direction=direction, sql_check=result)`.
Wymaga jawnego poprzedniego budżetu, wyłączonych usług, pustych punktów
montowania i kompletnej retencji. Funkcja ponownie sprawdza obrazy, manifesty
i konfigurację. Atomowo przenosi dziennik do
`data/.quota-closed-<batch_id>-<direction>` bez nadpisywania. Nie uruchamia usług.

Po przerwaniu przed zmianą nazwy marker pozostaje na miejscu. Wznów tylko
po ponownej weryfikacji w izolowanym oknie serwisowym. Jeśli marker zniknął,
porównaj zarchiwizowany dziennik z zachowaną wcześniej kopią. Przy niezgodności
pozostaw usługi zatrzymane. Po zatwierdzeniu sprawdź montowania brokera przed
dopuszczeniem Docker i ruchu. Po pierwszym zapisie nie zamieniaj obrazów na
stare kopie bez uzgodnienia nowych danych. Pełny restart serwera i test aplikacji
po przełączeniu wymagają osobnej maszyny próbnej.

## Profil szkolny na pustym serwerze

Przed pierwszym uruchomieniem instalatora Ubuntu lub RHEL w katalogu
nowej instalacji wykonaj `python3 scripts/init-env.py --school`. Polecenie
tworzy prywatny plik .env. Wybiera dwa projekty na konto, wspólną pulę
512 MiB i budżet 160 GiB dla platformy. Uzupełnij konfigurację Entra
przed uruchomieniem usług. Instalator generuje politykę brokera z tego pliku.
Domyślny tryb bez flagi zachowuje zgodność ze starszymi instalacjami.

Polecenie odmawia zastąpienia istniejącego pliku. Przy aktualizacji zachowaj
konfigurację i klucze. Zmniejszanie istniejących obrazów wymaga osobnej
migracji offline.

## Próba zmniejszenia kopii zapasowej do 512 MiB

Użyj zweryfikowanego archiwum z zaufanym manifestem. Zablokuj rotację
kopii na czas próby. Przykład dla systemd na Ubuntu, uruchamiany przez
administratora z katalogu repozytorium z ustawioną ścieżką BACKUP do
katalogu jednej kopii dziennej.

```bash
set -euo pipefail
exec 8</run/zawertun-backup.lock
flock -sn 8
cd "${BACKUP:?}"
digest=$(awk '$2=="./account-storage.tar.gz" {print $1}' SHA256SUMS)
[[ "$digest" =~ ^[0-9a-f]{64}$ ]]
systemd-run --quiet --collect --wait --pipe \
  -p DynamicUser=yes -p PrivateTmp=yes -p PrivateDevices=yes \
  -p PrivateNetwork=yes -p NoNewPrivileges=yes -p ProtectSystem=strict \
  -p ProtectHome=yes -p CPUQuota=50% -p IOWeight=10 -p Nice=15 \
  -p MemoryMax=384M -p TasksMax=10 -p RuntimeMaxSec=240 -p LimitFSIZE=2G \
  /usr/bin/python3 -I -c "$(cat "$OLDPWD/scripts/quota_resize_trial.py")" \
  "$digest" <account-storage.tar.gz
echo "$digest  account-storage.tar.gz" | sha256sum -c -
```

Skrypt wymaga e2fsprogs. Sprawdza SHA-256 przed odczytem tar, tworzy
tymczasową kopię bez montowania i porównuje zawartość plików, ścieżki,
tryby, UID, GID i grupy dowiązań twardych po resize2fs. Dopuszcza
utworzenie pustego katalogu /lost+found przez e2fsck. Odrzuca inne
naprawy, pliki specjalne i dowiązania symboliczne. Wynik nie obejmuje
ACL, xattr, metadanych katalogu głównego ani czasu modyfikacji.
Próba obsługuje maksymalnie 4096 wpisów na obraz i tylko obrazy powyżej
512 MiB. Przykładowa jednostka ogranicza rozmiar pliku do 2 GiB.
Wynik ready_for_migration pozostaje false. Przed zmianą limitów wymagane
są osobne próby przywrócenia oraz wycofania migracji offline.

Przy wznowieniu migracji starsze potwierdzenia bez sum kontrolnych
niezmienionych pul wymagają weryfikacji. Nie usuwaj blokady migracji.

Próba zapisuje dwie rzadkie kopie w prywatnym katalogu. Wymaga wolnego
miejsca na dwa pełne obrazy i 512 MiB zapasu. Po zmniejszeniu drugiej
kopii wykonuje zamianę nazw z synchronizacją katalogu po każdym kroku.
Ponownie sprawdza widoczne pliki, przywraca pierwszy obraz, porównuje
SHA-256 wszystkich jego bajtów ze strumieniem wejściowym i uruchamia
e2fsck w trybie tylko do odczytu. Pole image_rollback_verified dotyczy
wyłącznie obrazu. Próba nie uruchamia brokera, dziennika publikacji,
PostgreSQL ani usług użytkowników.

## Kontrola limitów przed zmianą wersji brokera

Przed wyłączeniem usług uruchom z zaufanego katalogu wydania
`sudo python3 -B scripts/quota_preflight.py`. Narzędzie odczytuje chronione
pliki konfiguracyjne oraz odpowiedzi health i host-usage lokalnego brokera.
Wyświetla tylko limity i stan kontroli. Nie wykonuje migracji.

Starszy broker z limitem wpisanym w kodzie może zgłaszać 122880 MiB,
chociaż bieżący domyślny limit wynosi 163840 MiB. Jeśli baseline_required
jest prawdziwe, zapisz rzeczywisty limit źródłowy w planie operacji.
Przed migracją, w trybie offline, przygotuj zgodną parę wejściową przez
`plan_with_verified_budget(env, policy, source_mib=...)` z wartością
potwierdzoną przez stary broker. Zachowaj oryginały w prywatnej kopii.
Pola old_env i old_policy zawierają jawny limit do przywrócenia,
a new_env i new_policy ustawienia docelowe. Nie wyświetlaj ich treści.
Przygotowanie tej pary nie zmienia plików. Dopiero po jej bezpiecznym
wdrożeniu i ponownej kontroli wykonaj snapshot i oblicz skróty dla SQL.
Nie używaj starych skrótów z konfiguracji bez jawnego limitu.

Przy starcie broker odrzuca m.in. nieprzypisane obrazy, niedokończoną
migrację oraz projekty przypisane do kilku pul przed montowaniem kont.
Jeśli zatrzyma się na tej kontroli, zachowaj dziennik i wszystkie kopie.
Nie usuwaj ręcznie znacznika ani obrazów. Test CI uruchamia montowanie
na osobnych kopiach i nie zwalnia blokady oryginalnej transakcji.

### Kontrola montowań po zamknięciu migracji

Po wyniku `archived` uruchom sam broker w oknie serwisowym. Pozostaw
Docker, aplikacje i ruch użytkowników wyłączone. W tej samej przestrzeni
montowań co broker wykonaj polecenie z tymi samymi danymi operacji.

```sh
sudo python3 -B scripts/quota_close.py verify-boot "$batch" "$direction" "$evidence" --snapshot-sha256 "$digest"
```

Wynik `mounts_verified` potwierdza zgodność konfiguracji, manifestów,
generacji, rozmiarów obrazów, montowań ext4 i powiązań projektów z UID
w chwili kontroli. Przy rollback oczekiwane są pierwotne generacje i limity.
Kontrola używa istniejącej blokady zapisu i niczego nie montuje. Jeśli
blokada jest zajęta, poczekaj na zakończenie odtwarzania. W razie błędu
pozostaw ruch wyłączony. Osobno sprawdź stan brokera, SQL i odpowiedzi
aplikacji przed otwarciem ruchu. Polecenie nie testuje restartu całego hosta.

### Kontrola działającego brokera

Przed dopuszczeniem ruchu wykonaj pełną kontrolę na wersji brokera
obsługującej quota-status. Obejmuje ona również weryfikację montowań.

```sh
sudo python3 -B scripts/quota_close.py verify-broker "$batch" "$direction" "$evidence" --snapshot-sha256 "$digest"
```

Wynik `broker_verified` wymaga zgodności aktywnych limitów konta, liczby
projektów na konto, budżetu platformy i rezerwy dysku. Narzędzie porównuje
też sumę rozmiarów aktywnych obrazów, listę pul i skrót mapy projektów
w pamięci brokera. Sprawdza, czy na dysku pozostała wymagana rezerwa.
Utrzymuj blokadę ruchu i zapisów przez cały czas kontroli. Zapytanie przez
gniazdo następuje po zwolnieniu blokady plików, aby uniknąć zakleszczenia.
Starszy broker bez quota-status nie przejdzie tej kontroli. Po wycofaniu
konfiguracji użyj zgodnej wersji z przywróconymi limitami. Kontrola nie
uruchamia usług ani nie potwierdza stanu SQL.

### Polecenia PostgreSQL w oknie serwisowym

Wykonuj te etapy osobno, w kolejności procedury offline. Użyj zaufanej
instalacji apps/backend jako użytkownik bez uprawnień root. Ustaw PGHOST
na bezwzględną ścieżkę chronionego katalogu gniazda .s.PGSQL.5432 oraz
PGDATABASE i PGUSER dla właściwej bazy. Polecenie nie uruchamia PostgreSQL,
nie blokuje ruchu aplikacji ani nie sprawdza kopii i obrazów. Zapewnij te
warunki osobno. Nie przekazuj sekretów w argumentach.

#### Eksport dziennika do SQL

Po przygotowaniu wszystkich obrazów, przy wyłączonych usługach, zapisz
w katalogu dowodów root 0700 plik `absence.json` root 0600. To mapa UUID
właściciela na dokładny tekst poświadczenia braku puli z kroku collect_root.
Użyj pustego obiektu JSON tylko wtedy, gdy wszystkie konta mają pule.
Zachowaj ten sam plik do collect_root. Eksport sprawdza sumy obu obrazów,
manifesty i konfigurację, więc przewidź czas na odczyt danych z HDD.

```sh
sudo python3 -B scripts/quota_inputs.py "$batch" "$evidence" "$PGDATABASE" verified --snapshot-sha256 "$digest"
```

Wynik to SHA-256 pliku `inputs.json` w katalogu dowodów. Zachowaj sumę
niezależnie. Przekaż sam plik zaufanemu operatorowi SQL przez prywatny kanał.
Nie udostępniaj mu katalogu migawek z sekretami. Po wykonaniu prepare
i publikacji wszystkich obrazów zatrzymaj usługi i powtórz kontrolę.

```sh
sudo python3 -B scripts/quota_inputs.py "$batch" "$evidence" "$PGDATABASE" published --snapshot-sha256 "$digest"
```

Porównaj wynik z zapisaną sumą sprzed publikacji przed wykonaniem apply.
W trybie published narzędzie pobiera pierwotne manifesty z zachowanych
kopii. Jeśli plik nie istnieje, narzędzie może też utworzyć go w tej fazie.
W takim przypadku najpierw przygotuj i zatwierdź plan. Istniejący plik
musi być identyczny. Po przerwaniu zapisu polecenie wznowi publikację
kompletnego pliku .inputs.next. W razie niezgodności zachowaj dowody
i pozostaw usługi zatrzymane. Eksport nie uruchamia bazy. Pełny zestaw
kont jest sprawdzany przez PostgreSQL podczas prepare i apply.

#### Format i wykonanie planu

Plik `inputs.json` przygotowany przez eksporter pozostaje w prywatnym katalogu.
Wymagany jest zwarty zapis UTF-8 z JSON.stringify bez końcowego znaku nowej
linii, do 32 MiB. Dokument zawiera dokładnie sześć pól.

- `format` ma wartość `quota-inputs-v1`.
- `batch` to UUID wspólnego dziennika.
- `database` musi odpowiadać PGDATABASE.
- `sourceConfigSha256` to suma zatwierdzonego old_env z jawnym budżetem.
- `plans` zawiera dane OwnerQuotaInput lub UnallocatedOwnerQuotaInput
  z accountQuotaReconcile.ts. Użyj identyfikatorów transakcji z planu
  publikacji i osobnych, stałych UUID dla wycofania operacji.
- `existing` zawiera wejścia ExistingPool dla pul już mających 512 MiB.

Zachowaj pliki w katalogu 0700, z prawami 0600. Poniższe polecenia pokazują
osobne etapy. Każdy wynik zapisz do nowego pliku. Po sukcesie sprawdź wynik,
utrwal plik oraz katalog przez fsync i zachowaj zatwierdzoną sumę SHA-256
przed następnym etapem. Po błędzie nie korzystaj z częściowego wyniku.

```sh
umask 077
set -C
node --import tsx src/quotaMaintenance.ts prepare "$inputs_sha" < "$inputs" > "$plan"
```

Przygotowanie pobiera migawki SQL i ponownie kontroluje komplet właścicieli
pod blokadami. Nie zmienia wierszy. Sprawdź i zapisz plan poza hostem.
Po publikacji obrazów, w fazie z samym PostgreSQL, użyj zatwierdzonej sumy
planu. Zachowaj dokładne bajty db-summary.json jako wynik apply.

```sh
node --import tsx src/quotaMaintenance.ts apply "$plan_sha" < "$plan" > "$summary"
```

W ostatniej fazie SQL wykonaj weryfikację z sumą SHA-256 pierwotnego
db-summary.json. Wynik to zawartość sql-apply.sha256 dla quota_close.py.

```sh
node --import tsx src/quotaMaintenance.ts verify-apply "$plan_sha" "$summary_sha" < "$plan" > "$apply_proof"
```

Tylko w przypadku wycofania, na odpowiednich etapach procedury offline,
użyj tego samego planu i tej samej sumy podsumowania. Pierwsze polecenie
zwraca rolled_back, drugie zapisuje dowód sql-rollback.sha256.

```sh
node --import tsx src/quotaMaintenance.ts rollback "$plan_sha" "$summary_sha" < "$plan" > "$rollback_result"
node --import tsx src/quotaMaintenance.ts verify-rollback "$plan_sha" "$summary_sha" < "$plan" > "$rollback_proof"
```

Po utracie odpowiedzi powtórz dokładnie tę samą operację na zachowanym
planie z nową ścieżką wyjściową. Nie generuj nowego planu ani UUID.
Przekaż zatwierdzone dowody do katalogu operatora jako prywatne pliki root.
Sumy kontrolne nie uwierzytelniają nadawcy. Nie używaj wejść od klientów.

### Aktywacja konfiguracji po zatwierdzeniu SQL

Po zakończeniu SQL apply zachowaj dokładne bajty zatwierdzonego planu
i wyniku operacji jako `plan.json` oraz `db-summary.json` w prywatnym katalogu
dowodów obok `inputs.json`, `absence.json` i katalogu migawki. Wymagane są
pliki root 0600 oraz katalog root 0700. Utrwal pliki i katalog przez fsync.
Użyj wcześniej zapisanych sum ze sprawdzonego źródła. Nie obliczaj ich
ponownie z niezweryfikowanej kopii. Zatrzymaj PostgreSQL i wszystkie usługi
korzystające z danych. Zachowaj blokadę startu usług.

```sh
sudo python3 -B scripts/quota_activate.py apply "$batch" "$evidence" \
  --snapshot-sha256 "$digest" --plan-sha256 "$plan_sha" --summary-sha256 "$summary_sha"
```

Polecenie wykonuje krok 4 procedury offline. Porównuje dane eksportu, plan,
identyfikatory transakcji i wynik SQL. Sprawdza budżety obu kierunków,
zapisuje `root-inventory.json` bez nadpisywania i wywołuje procedurę
aktywacji pod blokadami. Wynik `activated_fenced` oznacza, że blokada
migracji nadal obowiązuje. Następnie wykonaj końcową kontrolę SQL i procedurę
zamknięcia. Polecenie nie odpytuje działającej bazy i nie potwierdza
aktualności dowodów po wznowieniu zapisów.

Jeśli konieczne jest wycofanie przed otwarciem ruchu, najpierw przywróć
przeniesione kopie z retencji zgodnie z krokiem 6. Przy nadal opublikowanych
obrazach i zatrzymanych usługach wykonaj poniższą komendę.

```sh
sudo python3 -B scripts/quota_activate.py rollback "$batch" "$evidence" \
  --snapshot-sha256 "$digest" --plan-sha256 "$plan_sha" --summary-sha256 "$summary_sha"
```

Wynik `restored_fenced` potwierdza odtworzenie pary konfiguracyjnej.
Wycofanie SQL i obrazów pozostaje osobnym etapem. Po przerwaniu powtórz
ten sam kierunek z tymi samymi plikami i sumami. Brak pierwotnego
root-inventory.json po rozpoczęciu wymiany plików wymaga odzyskania
dowodów. Pozostaw usługi zatrzymane do wyjaśnienia rozbieżności.

### Publikacja i wycofanie całej partii obrazów

Narzędzie `quota_images.py` obsługuje gotowe, niezależnie zweryfikowane
obrazy. Nie tworzy ich i nie zmniejsza aktywnych systemów plików. Wymaga
wyłączonych usług, odłączonych obrazów, sprawdzonej kopii zapasowej oraz
blokady startu przez całe okno serwisowe. Przed pierwszym przeniesieniem,
gdy wszystkie wpisy mają fazę verified, zachowaj sumę SHA-256 dokładnych
bajtów `data/.account-migration.pending` jako `verified_sha`. Używaj oryginalnej
sumy także po awarii i przy wycofaniu. Program odtwarza stan verified do
porównania, zachowując kolejność właścicieli, generacje i sumy obrazów.

Wykonaj eksport quota_inputs.py verified i zachowaj jego sumę jako
`inputs_sha`. Przygotuj i zatwierdź plan SQL. Ponownie zatrzymaj bazę.
W zaufanym katalogu instalacji wykonaj sprawdzenie, a po jego powodzeniu
publikację. Przykład wymaga Bash.

```bash
image_args=("$batch" "$evidence" --snapshot-sha256 "$digest"
            --journal-sha256 "$verified_sha" --inputs-sha256 "$inputs_sha")
sudo python3 -B scripts/quota_images.py check-publish "${image_args[@]}"
sudo python3 -B scripts/quota_images.py publish "${image_args[@]}"
```

Każde polecenie sprawdza całą partię pod blokadami. Planując czas na HDD,
uwzględnij wielokrotny odczyt obrazów. Publikacja zmienia kolejno pliki
jednego właściciela, pozostawiając oryginały w katalogach roboczych.
Po wyniku remaining=0 i fenced=true wykonaj eksport published i porównaj
sumę przed SQL apply. Nie uruchamiaj usług dla użytkowników.

Wycofanie tą komendą dotyczy w pełni opublikowanej partii po aktywacji.
Przywróć wcześniej pliki z retencji, wycofaj konfigurację i SQL, wykonaj
verify-rollback i zapisz wynik jako `sql-rollback.sha256`. Zatrzymaj bazę.
Użyj tych samych trzech sum i katalogu z pierwotnymi dowodami.

```bash
sudo python3 -B scripts/quota_images.py check-rollback "${image_args[@]}"
sudo python3 -B scripts/quota_images.py rollback "${image_args[@]}"
```

Po przerwaniu powtórz ten sam kierunek z zachowanymi argumentami. Narzędzie
najpierw kończy przerwaną operację, pomija zakończonych właścicieli i nie
zdejmuje blokady. Nie zmieniaj kierunku w trakcie publikacji. Niezgodność
danych, niepełny zapis dziennika lub konieczność wycofania przed pełną
aktywacją wymagają osobnego sprawdzenia stanu. Po odtworzeniu obrazów
wykonaj procedurę zamknięcia w kierunku rollback.

### Przygotowanie osobnego obrazu 512 MiB na serwerze

Uruchamiaj z zaufanego katalogu wydania jako root. Wymagany jest chroniony
katalog /opt/zh-releases root 0700, systemd i e2fsprogs. Źródło przekazuj
przez deskryptor tylko do odczytu. Nie kieruj programu na zamontowany
obraz. Do próby na działającej platformie używaj wyłącznie ukończonej
kopii dziennej z jedną pulą i zachowaj blokadę rotacji kopii.

```bash
set -euo pipefail
exec 8</run/zawertun-backup.lock
flock -sn 8
python3 -B scripts/quota_candidate.py backup "$archive_sha" < "$backup/account-storage.tar.gz"
```

Dla surowego pliku z jednej odłączonej puli użyj poniższego polecenia
w oknie serwisowym. Osobno zapewnij blokadę zapisu, potwierdź brak
mapowań loop i użyj zatwierdzonej sumy SHA-256 źródła z dziennika.

```bash
python3 -B scripts/quota_candidate.py image "$source_sha" < "$detached_image"
```

Usługa tymczasowa zh-quota-candidate.service ogranicza równoległość do jednej
próby, CPU do 50% jednego rdzenia, pamięć do 384 MiB i czas do 480 s.
Proces bez uprawnień root pracuje w prywatnym katalogu tymczasowym.
Zaplanuj miejsce na dwie pełne kopie źródła, wynik i co najmniej 5 GiB
rezerwy. Kontrola wolnego miejsca jest chwilowa. Nie uruchamiaj jednocześnie
innych ciężkich zadań dyskowych.

Pole staging wskazuje prywatny podkatalog /opt/zh-releases. Po poprawnym
odczycie kontrolnym zawiera candidate.img i report.json. Pliki partial po
przerwaniu wymagają osobnej kontroli. Wynik z kopii zapasowej służy wyłącznie
do prób. Nie podmieniaj nim bieżącego obrazu. Przed publikacją wymagane są
aktualne dane źródłowe, pełna weryfikacja metadanych i powiązanie kopii
z dziennikiem pod blokadami. Skrypt nie przenosi obrazów do katalogu produkcji,
nie zmienia limitów i nie uruchamia usług użytkowników.

### Zachowanie rzeczywistego limitu starego brokera

Przed etapem verified utwórz nowy UUID partii i prywatny katalog dowodów
root 0700 poza danymi klientów, repozytorium i katalogami publicznymi.
W działającej instalacji uruchom poniższe polecenie z zaufanego wydania.

```bash
sudo python3 -B scripts/quota_baseline.py prepare "$batch" "$evidence"
```

Zachowaj wynik baseline_sha256 niezależnie od kopii. Pliki źródłowe w
katalogu dowodów zawierają sekrety i wymagają takiej samej ochrony jak
konfiguracja produkcyjna. Operacja prepare zachowuje oryginalne bajty
i limit odczytany przez gniazdo brokera. Nie zmienia aktywnych plików.
Tuż przed oknem serwisowym potwierdź zgodność z bieżącym stanem.

```bash
sudo python3 -B scripts/quota_baseline.py check "$batch" "$evidence" --baseline-sha256 "$baseline_sha"
```

Po potwierdzeniu niezależnej kopii, zatrzymaniu wszystkich usług i
zablokowaniu ich automatycznego startu, przed utworzeniem dziennika
obrazów wykonaj następujące polecenie.

```bash
sudo python3 -B scripts/quota_baseline.py pin "$batch" "$evidence" --baseline-sha256 "$baseline_sha"
```

Pin zapisuje jawny limit źródłowy w obu plikach i tworzy migawkę dla
kolejnych etapów. Zachowaj snapshot_sha256 jako digest. Na tym etapie
instalacja nadal używa starego limitu. Po przerwaniu wymiany plików
można powtórzyć pin z tym samym UUID i sumą. W przypadku niepełnej
migawki lub rozbieżności pozostaw usługi wyłączone i sprawdź dowody.
Przy wycofaniu do wersji obsługującej konfigurowalny limit zachowaj
jawny budżet źródłowy. Przywrócenie starego pliku bez limitu może
uruchomić nową wartość domyślną.

### Od odłączonych obrazów do dziennika verified

Po pin, przed eksportem verified, wyłącz automatyczny start i zatrzymaj
wszystkich konsumentów. Wymagana jest świeża, niezależna i sprawdzona
kopia danych. Odmontuj powiązania projektów i pule zgodnie z procedurą
serwisową. Potwierdź brak mapowań loop oraz zapisów z innych przestrzeni
montowań. Katalog /opt/zh-releases musi mieć tryb 0700, należeć do root
i znajdować się na tym samym systemie plików co account-images.

```bash
sudo python3 -B scripts/quota_prepare.py "$batch" "$evidence" --snapshot-sha256 "$digest"
```

Program tworzy dziennik przed uruchomieniem pierwszego procesu kopiowania.
Weryfikuje sumy źródeł i tworzy osobny obraz dla każdego zmienianego konta.
Nie podmienia oryginałów. Konto z pulą 512 MiB pozostaje bez zmian. Wynik
journal_sha256 oraz plik journal-verified.json należy zachować niezależnie.
Przed publikacją potwierdź zgodność pełnych metadanych projektów i wykonaj
eksport verified. Wynik verified dotyczy przygotowania obrazów i nie oznacza
zgody na uruchomienie usług. Kontrola debugfs nie obejmuje ACL i xattr.

Po przerwaniu ponów komendę z tym samym UUID i sumą. Jeśli proces zakończył
się po przeniesieniu obrazu, program sprawdzi sumę kandydata z potwierdzenia
i dokończy wpis w dzienniku. Zmiana źródła lub nieznany obraz wymaga kontroli.
Pozostaw blokadę startu. Nie przenoś ręcznie obrazów próbnych z kopii dziennej.

### Metadata gate for offline preparation

Run one revision throughout a batch. The isolated ext4 worker checks the
root directory and descendants, including raw mtime fields, before and after
resize and again after the scratch swap. It batches 64 numeric inode queries
per debugfs process. Extended attributes (including POSIX ACLs and SELinux
labels) are currently unsupported. If present, keep the source intact and
stop migration. Do not remove labels or turn off enforcement to pass this gate.

The worker report and the private candidate receipt carry the inventory
version `ext4-mtime-no-xattrs-v1`. Replaying preparation with older or
mismatched receipts is refused. Never edit receipts or remove a pending
journal. For an in-flight legacy batch use its original version for recovery.
A previous journal hash alone does not attest to the new inventory checks.

### Pule o istniejącym limicie 512 MiB

W partii mieszanej eksport verified zapisuje w prywatnym katalogu dowodów
plik `unchanged-pools.json` przed `inputs.json`. Wiąże identyfikator partii
i sumę migawki konfiguracji z SHA-256 każdego niezmienianego obrazu oraz
jego manifestu. Zachowaj plik z pozostałymi dowodami. Publikacja, aktywacja,
wycofanie i przeniesienie do archiwum sprawdzają zgodność z tym zapisem.
Zmiana bajtów przy tej samej wielkości obrazu przerywa operację. Nie
odtwarzaj brakującego potwierdzenia z aktualnych obrazów. Dla wcześniejszej
partii użyj wersji narzędzi, która ją rozpoczęła, i utrzymaj blokadę zapisu.

### Przerwanie zapisu dziennika obrazów

Jeżeli proces zginął tuż przed zamianą pliku dziennika, pozostają
`.account-migration.pending` i `.account-quota.next`. Nie usuwaj żadnego
pliku. Zwykła publikacja i start usług nadal są zablokowane. Utrzymaj
tryb offline i użyj pierwotnych argumentów image_args z powyższej procedury.
Wybierz wyłącznie kierunek przerwanej operacji.

```bash
sudo python3 -B scripts/quota_images.py recover-journal-publish "${image_args[@]}"
```

Dla przerwanego wycofania po zweryfikowaniu SQL i konfiguracji użyj
`recover-journal-rollback` zamiast `recover-journal-publish`.
Polecenie kończy tylko pojedynczą zamianę dziennika. Sprawdza dokładne
bajty następnego kroku, zatwierdzone sumy i odłączone obrazy. Nie zmienia
obrazów, bazy ani usług. Ponów check-publish i publish lub check-rollback
i rollback. Jeżeli plik tymczasowy jest niepełny, brakuje dowodu lub nie
masz pewności co do kierunku, zachowaj oba pliki i blokadę startu.
Ta procedura nie obsługuje anulowania partii przed transakcją SQL.

### Limit szkolny od 16 grudnia 2026

Profil `init-env.py --school` przydziela dwa miejsca i jedną pulę 512 MiB.
Jeden projekt może zająć większość puli. Pliki drugiego korzystają z reszty,
z uwzględnieniem narzutu ext4. W trybie account MAX_PROJECTS wyznacza też
maksimum dla administratora. Przy starcie backend obniża wyższe wartości
i rejestruje zmianę. Nie zwiększa limitów indywidualnych ani nie usuwa
nadmiarowych projektów. Przywrócenie większego maksimum nie podnosi
automatycznie indywidualnych limitów. Migracja istniejącego obrazu
wymaga odrębnej procedury offline.

### Anulowanie przed SQL apply

Użyj tylko po zatwierdzeniu planu i przed zatwierdzeniem zmian w PostgreSQL.
Jeśli SQL apply zakończył się lub wynik jest nieznany, najpierw ustal stan
w bazie. Odmowa verify-source oznacza konieczność dalszej diagnostyki.
Nigdy nie usuwaj dowodów, aby przejść kontrolę. Jeśli istnieje przerwany
zapis publikacji, najpierw użyj recover-journal-publish zgodnie z opisem
powyżej. Nie uruchamiaj usług dla użytkowników ani innych operacji SQL.

W fazie z wyłącznie izolowanym PostgreSQL wykonaj jako operator SQL
w katalogu backendu polecenie z zatwierdzonym planem.

```bash
node --import tsx src/quotaMaintenance.ts verify-source "$plan_sha" < "$plan" > "$source_proof"
```

Odbierz wynik bezpośrednio od zaufanego operatora. Zapisz 64 bajty wyniku
w prywatnym katalogu dowodów jako sql-source.sha256, obok plan.json.
Oba pliki muszą należeć do root, mieć tryb 0600 i być utrwalone przez fsync.
Wyłącz PostgreSQL. Utrzymaj blokadę zapisu do zakończenia procedury.
Po utracie wyłączności powtórz kontrolę SQL. Wykorzystaj tablicę
image_args z pierwotnego etapu publikacji.

```bash
abort_args=("${image_args[@]}" --plan-sha256 "$plan_sha")
sudo python3 -B scripts/quota_abort.py check "${abort_args[@]}"
sudo python3 -B scripts/quota_abort.py restore "${abort_args[@]}"
sudo python3 -B scripts/quota_abort.py check "${abort_args[@]}"
```

Pierwsze restore blokuje ponowną publikację. Po przerwaniu restore
powtórz je. Jeśli pozostał kompletny plik .account-quota.next z anulowania,
użyj recover-journal zamiast restore, a potem ponów restore.
Niepełny plik wymaga ręcznej analizy.

Po wyniku remaining=0 i potwierdzeniu aktualności kontroli SQL można
zakończyć anulowanie. Polecenie zachowuje kandydatów w katalogu
.quota-retained-UUID i przenosi dziennik do .quota-closed-UUID-abort.

```bash
sudo python3 -B scripts/quota_abort.py close "${abort_args[@]}"
```

Po przerwaniu przenoszenia plików przy nadal obecnym dzienniku powtórz
close. Jeśli dziennik został już przeniesiony, sprawdź stan końcowy.
Przy nadal zablokowanym Dockerze uruchom tylko nowy broker z pierwotną
konfiguracją. Wymagane są zamknięty dziennik anulowania i świeży wynik
verify-source uzyskany przed zamknięciem. Zachowaj blokadę zapisów.

```bash
sudo python3 -B scripts/quota_abort.py verify-broker "${abort_args[@]}"
```

Wymagaj broker_verified=true. Kontrola porównuje pierwotną konfigurację,
generacje, właścicieli, montowania i trasy brokera. Sprawdza obecność
i rozmiar odłożonych obrazów, bez ponownego czytania ich treści.
Nie używaj tego trybu po zmianie SQL lub aktywnej konfiguracji.
Wznowienie kontenerów opisano na końcu dokumentu.

### Izolowany PostgreSQL na Ubuntu 26.04

Docker na tej instalacji zależy od usługi magazynu. Podczas zmiany obrazów
obydwie usługi muszą pozostać wyłączone. Narzędzia poniżej uruchamiają
jedną fazę SQL z lokalnych plików przypiętego obrazu PostgreSQL 17 Alpine.
Nie uruchamiają Docker Engine ani stosu Compose w fazie offline.
Wymagają systemd, Python 3.12+, Node 22 pod /usr/bin/node, linuksowego
x86-64, standardowego wolumenu zawertun_postgres i lokalnej bazy zawertun.
Nie stosuj ich do repliki, innego wolumenu, zewnętrznego WAL lub tablespace.
Ten wariant przetestowano na Ubuntu. Wsparcie SELinux/RHEL wymaga osobnego
testu, zachowaj tryb Enforcing.

#### Przygotowanie bez przestoju

Na zaufanej maszynie z zależnościami backendu z pliku blokady uruchom
z katalogu repozytorium polecenia

```bash
npm ci --prefix apps/backend
bash scripts/build-quota-sql-kit.sh "$out"
tar -C "$out" -czf "$archive" .
sha256sum "$archive"
```

Użyj nowego katalogu wyjściowego i archiwum poza nim. Przenieś pakiet do
nowego katalogu root o prawach 0700 w /opt/zh-releases. Przed rozpakowaniem
zweryfikuj sumę archiwum z niezależnym zapisem z maszyny budującej.
Wykonaj jako root z katalogu pakietu

```bash
tar --no-same-owner -xzf "$archive"
sha256sum --quiet -c SHA256SUMS
python3 -B scripts/quota_pg_stage.py
```

Zachowaj wypisany skrót jako kit_sha poza pakietem. Przygotowanie odczytuje
identyfikator klastra, sprawdza obraz i ścieżkę danych. Eksportuje **nowy,
nigdy nieuruchomiony kontener** bez dostępu do danych instalacji i usuwa
tylko ten kontener. Nie używa docker pull. W razie przerwania zachowaj
niekompletny katalog i sprawdź stan tymczasowego kontenera przed ponowieniem.
Do ponownego przygotowania użyj nowego katalogu.

```bash
python3 -B tests/quota_pg_trial.py "$kit_sha"
```

Próba uruchamia osobną bazę w świeżym katalogu w /run. Wprowadza dwa
syntetyczne projekty, wykonuje prepare, verify-source, apply, ponowienie
apply, verify-apply, rollback i verify-rollback. Po czterech poprawnych
zatrzymaniach usuwa tylko dane własnej próby. Przed ponowieniem sprawdź
ewentualne pozostałości przerwanego testu. Próba nie przełącza usług.

#### Jedna faza w uzgodnionym oknie serwisowym

Wykonaj wszystkie wcześniejsze kontrole migracji. Wyłącz dostęp do zapisu.
Wymagana jest trwała blokada startu jednostek docker.service, docker.socket
i zawertun-storage.service ze stanem inactive i masked, także po restarcie.
Zachowaj oryginalne pliki jednostek i stany ich włączenia. Lokalnego pliku
jednostki w /etc/systemd/system nie wolno nadpisywać w celu wymuszenia maski.
Sprawdź brak pozostałych zadań Docker i odłączenie wolumenów projektów.
Katalog dowodów musi być prywatny i odrębny od katalogu pakietu.

Uruchamiaj każde polecenie osobno w odpowiedniej fazie. Początkowa tablica
image_args pochodzi z instrukcji publikacji obrazów. Użyj nazwy bazy zawertun
w eksporcie verified. Wynik zawiera nazwę pliku i SHA-256 jego dokładnej
zawartości. Sprawdź każdy wynik przed kolejną zmianą.

1. Przy dzienniku verified przygotuj plan i zachowaj zwrócony skrót plan_sha.

```bash
sql_args=("${image_args[@]}" --kit-sha256 "$kit_sha")
python3 -B scripts/quota_pg_step.py prepare "${sql_args[@]}"
```

2. Opublikuj obrazy i potwierdź zgodność eksportu published z pierwotnym
inputs_sha. Następnie wykonaj apply i zachowaj zwrócony skrót summary_sha.

```bash
plan_args=("${sql_args[@]}" --plan-sha256 "$plan_sha")
python3 -B scripts/quota_pg_step.py apply "${plan_args[@]}"
```

3. Po potwierdzonej aktywacji konfiguracji, jeszcze przed przeniesieniem
oryginałów do retencji, zweryfikuj bazę. Dalej użyj procedury quota_close
z tego dokumentu. Nie dopuszczaj użytkowników przed kontrolą brokera.

```bash
summary_args=("${plan_args[@]}" --summary-sha256 "$summary_sha")
python3 -B scripts/quota_pg_step.py verify-apply "${summary_args[@]}"
```

4. W razie wycofania po aktywacji przywróć wcześniej pliki z retencji
i konfigurację. Dziennik obrazów musi nadal być w stanie published.
Polecenie rollback wykonuje także verify-rollback i zapisuje potwierdzenie.
Potem wycofaj obrazy i zamknij dziennik zgodnie z procedurą rollback.

```bash
python3 -B scripts/quota_pg_step.py rollback "${summary_args[@]}"
```

5. Tylko przy wyborze anulowania **przed SQL apply** wykonaj verify-source
zamiast apply. Zapis sql-source.sha256 blokuje późniejsze apply w tym trybie.
Przejdź do instrukcji quota_abort i nie zmieniaj kierunku operacji.

```bash
python3 -B scripts/quota_pg_step.py verify-source "${plan_args[@]}"
```

Po utracie odpowiedzi zachowaj stan offline. Sprawdź stan jednostek
zh-quota-pg-*, klastra i dowodów. Nie usuwaj postmaster.pid ani dzienników.
Jeżeli nie ma działającego procesu i klaster zamknięto poprawnie, ponów
ten sam krok z tymi samymi skrótami. Nie zaczynaj nowej partii.
Próba na danych syntetycznych nie obejmuje restartu całego hosta ani
rzeczywistej zmiany puli użytkownika.

### Blokowanie lokalnej jednostki brokera na Ubuntu

Na tej instalacji jednostka statyczna jest zwykłym plikiem
`/etc/systemd/system/zawertun-storage.service`. Nie zastępuj jej przez
`systemctl mask --force`. Przed oknem serwisowym odczytaj skrót pliku,
porównaj go z zatwierdzonym plikiem i zapisz poza katalogiem roboczym.

```bash
sudo python3 -B scripts/quota_unit.py inspect
```

W uzgodnionym oknie najpierw zatrzymaj ruch, zapis i zadania zgodnie
z procedurą migracji. Zapisz dotychczasowe stany jednostek. Zatrzymaj
i trwale zamaskuj docker.service oraz docker.socket, zatrzymaj brokera.
Sprawdź też zadania containerd, czytnik statyczny i montowania. Wartość
`unit_sha` musi pochodzić z wcześniejszego przeglądu.

```bash
sudo python3 -B scripts/quota_unit.py mask --unit-sha256 "$unit_sha"
```

Skrypt wymaga nieaktywnych jednostek i braku oczekujących zadań.
W jednym wywołaniu renameat2 wymienia plik z dowiązaniem do /dev/null.
Oryginał zachowuje numer inode i pozostaje pod nazwą
`.zawertun-storage.quota-unit` w tym samym katalogu. Po synchronizacji
katalogu skrypt przeładowuje definicje systemd i sprawdza blokadę.
Nie uruchamia i nie zatrzymuje usług. Nie wznawiaj zapisów po błędzie.

Po zamknięciu dziennika i sprawdzeniu wersji brokera oraz konfiguracji,
przed krokiem verify-boot, odtwórz jednostkę. Docker pozostaje zablokowany.

```bash
sudo python3 -B scripts/quota_unit.py restore --unit-sha256 "$unit_sha"
```

Przy przerwaniu operacji sprawdź stan przez inspect. W stanie prepared
oryginalny plik jest na miejscu i pozostało pomocnicze dowiązanie.
Ponów przerwaną komendę z pierwotnym skrótem, także po utracie odpowiedzi
przy przeładowaniu systemd. Nie usuwaj ręcznie żadnego z obu wpisów.
Przy niezgodności skrótu lub aktywnym dzienniku wyjaśnij stan offline.
Uruchom sam broker i sprawdź verify-boot oraz verify-broker przed
przywróceniem pierwotnego stanu Dockera.

Test na osobnym drzewie systemd uruchom poleceniem
`python3 -B -m unittest discover -s tests -p test_quota_unit.py`.
Sprawdza on rozpoznanie maski przez systemctl --root i wznowienie po
przerwaniu wymiany. Nie symuluje pełnego restartu hosta.

### Atomowa aktualizacja starszego brokera na Ubuntu

Jeśli poprzedni broker nie rozpoznaje quota-status, przygotuj katalog
skryptów przed wyłączeniem usług. Polecenia wykonuj jako root z prywatnego
pakietu zbudowanego przez build-quota-sql-kit.sh. Sprawdź najpierw skrót
pliku SHA256SUMS z zaufanego wydania, a następnie sumy plików. Katalog
pakietu musi mieć tryb 0700 i znajdować się na tym samym systemie plików
co /opt/zawertun-host. Nie używaj katalogu roboczego instalacji.

```bash
sha256sum --quiet -c SHA256SUMS
python3 -B scripts/quota_broker.py prepare
python3 -B scripts/quota_broker.py inspect
```

Zapisz w prywatnym rejestrze operacji wyniki original jako old_sha i
candidate jako new_sha. Przed przełączeniem sprawdź, że pola live i retained
odpowiadają im w tej kolejności. Narzędzie przygotowuje broker-swap tylko
raz. W razie niepełnego zapisu przygotuj osobny pakiet. Nie nadpisuj
wcześniejszej wersji. Nie usuwaj pakietu po przełączeniu.

Do nowego katalogu trafiają storage.py, shared_account_storage.py,
configure-storage-policy.py i storage_policy.py z wydania. Pozostałe skrypty
zachowują treść i tryb. Nie są kopiowane pliki __pycache__. Katalog główny
traci zapis grupowy. Narzędzie wymaga lokalnej grupy root bez dodatkowych
członków, zwykłych plików root:root i standardowego układu skryptów bez
dodatkowych montowań, dowiązań oraz rozszerzonych atrybutów. Dotyczy to
instalacji Ubuntu. Nie usuwaj etykiet SELinux w celu obejścia kontroli.

Wykonaj install po quota_baseline.py pin, przed utworzeniem dziennika
zmiany obrazów. Docker, jego gniazdo i broker muszą pozostać zamaskowane,
czytnik statyczny zatrzymany. Użyj pierwotnego skrótu snapshot_sha256
z pin oraz zatwierdzonej pary skrótów skryptów.

```bash
broker_args=(--old-sha "$old_sha" --new-sha "$new_sha" --batch "$batch"
  --evidence "$evidence" --snapshot-sha256 "$digest")
python3 -B scripts/quota_broker.py install "${broker_args[@]}"
python3 -B scripts/quota_broker.py inspect
```

Po wymianie live ma odpowiadać new_sha, retained ma odpowiadać old_sha.
Jeżeli połączenie zostanie przerwane, sprawdź oba skróty. W tym samym
etapie offline można powtórzyć install z tymi samymi argumentami.
Wymiana korzysta z renameat2 i synchronizacji obu katalogów nadrzędnych.
Nie uruchamia usług i nie modyfikuje konfiguracji ani obrazów.

Wycofanie **kodu** jest osobnym krokiem. Po rozpoczęciu zmiany kwot
najpierw zakończ wycofanie SQL, obrazów i konfiguracji zgodnie z procedurą.
Wymagany jest zamknięty dziennik i jawny źródłowy budżet z pin.
Wyłącznie gdy trzeba przywrócić starszy kod, wciąż przy pełnej blokadzie,
wykonaj poniższe polecenia.

```bash
python3 -B scripts/quota_broker.py revert "${broker_args[@]}"
python3 -B scripts/quota_broker.py inspect
```

Po powrocie do starego kodu quota-status pozostaje niedostępne.
Nie odblokowuj ruchu na podstawie samego wyniku wymiany. Zachowaj
aktualny broker do odbioru verify-broker także po cofnięciu samych kwot.

### Powolny start wielu pul na HDD

W trybie account broker wysyła powiadomienia systemd po weryfikacji
kolejnej puli i jej powiązań, najwyżej raz na 30 sekund. Pierwsza pula
musi zostać zweryfikowana przed upływem początkowych 180 sekund.
Każdy sygnał daje do 180 sekund na dalszy postęp. Łączny budżet od
uruchomienia procesu wynosi 15 minut. Sam upływ czasu nie odnawia
limitu. Gotowość następuje dopiero po utworzeniu gniazda brokera.
Tryb --restore nie przedłuża limitu. Sprawdź stan i dziennik jednostki
zawertun-storage.service zanim odblokujesz Docker po awarii.
Zasady TimeoutStartSec opisuje [systemd.service](https://man7.org/linux/man-pages/man5/systemd.service.5.html).

### Zachowanie stanu PHP i SFTP w uzgodnionym oknie

Kontenery projektów powstają poza Compose. Po świadomym zatrzymaniu
przez operatora mogą pozostać wyłączone. Narzędzie quota_runtime.py
obsługuje dedykowany host Ubuntu, lokalny broker Node i bazę zawertun.
Nie używaj go przy eksperymentalnym właścicielu Rust. Przed oknem sprawdź
zgodność bieżących kontenerów i wpisów w PostgreSQL bez zmiany ich stanu.

```bash
python3 -B scripts/quota_runtime.py preview
```

W oknie zamknij ruch i poczekaj na zakończenie sesji HTTP, terminali,
transferów i innych zapisów. Zamknij sesje net2ftp. Narzędzie nie sprawdza,
czy użytkownicy zakończyli pracę. Nie odtwarza tymczasowych sesji.
Zatrzymaj panel, tunel, konsole i pozostałe usługi zapisujące. Przed
wyłączeniem baz i Dockera pozostaw uruchomione tylko zh-postgres,
zh-mariadb, zh-runtime i zatwierdzone kontenery projektów. Przygotuj
ten sam prywatny katalog dowodów i identyfikator partii co dla migracji.

```bash
rt=(--batch "$batch" --evidence "$evidence")
python3 -B scripts/quota_runtime.py capture "${rt[@]}"
```

Zapisz runtime_sha256 poza katalogiem roboczym jako runtime_sha.
Używaj tej samej wersji zestawu od capture do resume. Bieżący format
utrwala UID projektu razem z właścicielem. Nie podmieniaj narzędzi
w trakcie rozpoczętej operacji i nie uzupełniaj starszych plików ręcznie.
Porównaj liczbę aktywnych kontenerów z inwentaryzacją. Dopiero wtedy
zatrzymaj przez broker wcześniej uruchomione SFTP i PHP. Inny aktywny
kontener lub zmieniona konfiguracja powoduje odmowę.

```bash
rt+=(--runtime-sha256 "$runtime_sha")
python3 -B scripts/quota_runtime.py drain "${rt[@]}"
```

Po potwierdzeniu drain zatrzymaj bazy i runtime, dalej stosuj procedurę
blokowania usług i migracji. Przy utracie odpowiedzi ponów tę samą fazę
po sprawdzeniu stanu. Nie edytuj plików runtime-*. Po zakończeniu apply
lub rollback wymagane są archived, verify-boot i verify-broker. Zachowaj
nowy broker do weryfikacji. Przywróć izolację sieci i Docker w bezpiecznej
kolejności. Przed otwarciem ruchu uruchom wyłącznie trzy usługi bazowe
z katalogu instalacji i poczekaj na ich healthcheck. Sprawdź również
czy na hoście działa właściwa ochrona sieci i nie ruszyły inne usługi.

```bash
(cd /opt/zawertun-host && docker compose up -d --wait --no-deps postgres mariadb runtime)
```

Dla zakończonego apply lub rollback ustaw odpowiednią wartość direction.

```bash
python3 -B scripts/quota_runtime.py resume "${rt[@]}" --direction "$direction" --snapshot-sha256 "$digest"
```

Po anulowaniu przed zmianą SQL wykonaj zamiast tego poniższe polecenie.
Wymaga ono pomyślnego quota_abort.py verify-broker i tych samych trzech
usług bazowych. Użyj zapisanych wcześniej sum zatwierdzonego dziennika
verified, wejścia i planu. Nie wyliczaj ich ponownie po awarii.

```bash
python3 -B scripts/quota_runtime.py resume "${rt[@]}" --direction abort \
  --snapshot-sha256 "$digest" --journal-sha256 "$verified_sha" \
  --inputs-sha256 "$inputs_sha" --plan-sha256 "$plan_sha"
```

Resume wymaga potwierdzonej wersji dziennika i ponownie wykonuje
verify-broker. Sprawdza właściciela, generację, pełne identyfikatory
kontenerów i obrazów, sieć i przypisanie portu SFTP do 127.0.0.1.
Dla każdej wznawianej witryny porównuje właściciela oraz UID z PostgreSQL
z powiązaniem w sprawdzonym manifeście puli. Ponawia odczyt uprawnień
przed pierwszym startem. Blokada zapisów nadal jest wymagana.
Sprawdza też zgodność limitu RAM z zatwierdzoną konfiguracją i odrzuca
wznowienie konta wyłączonego lub z aktywną blokadą. Jeśli polityka
zmieniła się podczas przerwy, ponownie sprawdź stan przed otwarciem ruchu.
Uruchamia po jednym kontenerze przez broker z kontrolą zasobów. PHP
wraca przed SFTP. Sprawdź verified_running przed przywróceniem pozostałych
usług. Potwierdzenie końcowe blokuje ponowne użycie starej listy.

Jeśli port SFTP zmienił się, wystąpił błąd lub anulowano migrację przed
zamknięciem dziennika, pozostaw ruch zamknięty. Uzgodnij stan ręcznie
z prywatnym rejestrem i PostgreSQL. Nie włączaj wszystkich kontenerów
według prefiksu nazw. Próbne uruchomienie na środowisku testowym jest
wymagane przed wykorzystaniem mechanizmu na danych uczniów.

### Próba dwóch witryn na jednym koncie

W zadaniu CI `rust-docker-adoption` skrypt `test-native-sftp.sh`
tworzy jednorazową pulę 1200 MiB z projektem PHP i statycznym.
Przesyła plik przez SFTP, sprawdza blokadę konta, zatrzymuje kontenery
i odmontowuje obie witryny. Przygotowuje kopię 512 MiB przez systemd,
uruchamia PostgreSQL do operacji SQL, a po zamknięciu dziennika ponownie
montuje pulę i sprawdza trasy przez gniazdo brokera. Pusta mapa tras
musi zatrzymać wznowienie przed pierwszym startem. Po poprawnym
wznowieniu test sprawdza wykonanie PHP, dane statyczne, zawartość pliku
SFTP, klucz hosta i odmowę dostępu poprzednim kluczem.

Próba wymaga pustego środowiska GitHub-hosted. Nie uruchamiaj jej
na instalacji szkolnej. Obrazy w katalogu roboczym pozostają na maszynie
jednorazowej aż do jej wycofania. Podczas operacji dyskowych Docker
pozostaje dostępny z pustą listą działających kontenerów. Osobnej próby
wymagają blokada usług systemd, restart hosta i przywrócenie ruchu.
