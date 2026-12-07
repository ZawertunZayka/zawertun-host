# Actual executable runtime composition — 2026-12-06

## Scope and reproducibility

Restricted disposable GitHub-hosted Ubuntu24.04 lab via the existing
scripts/test-runtime-docker.sh. One real PHP container, real PostgreSQL over a
Unix socket/noTCP/networknone, actual SQLx/Bollard, kernel isolation checks,
full managed-fleet verification and private Unix peer authenticated HTTP.
No physical i5-4440/HDD result, no 300-user benchmark and no production changes.
Local workstation has no Docker/PostgreSQL, so local test returns without these
fixtures must not be reported as real integration passes.

## Local focused checks

- Runtime API6 tests initially passed, including actual Unix HTTP/kernel UID.
- Activity4 tests passed: concurrent bounds, reserved-only expiry, idempotence,
  explicit safe rejection cleanup and retained Active after listener/coordinator
  handles drop while the supervisor remains live.
- Additional stopped-target reservation and transport-timeout regression passed.
- CLI refusal2tests passed, bin Clippy passed before final activity admission edit.
- Existing focused PHP/fleet/startup checks remain documented separately.

## Preserved CI failures

- d2f2e5f: run47703786140, Dockerjob146253539467; paired47703793133 also failed.
  Existing PHP HTTP/kernel and actual Docker stop/start profile passed. Added PG
  did not become ready. Official image initialization uses its default Unix
  socket; overriding the only socket broke docker_process_sql. Fix83c4e7e retains
  the default socket alongside the private mounted one, still disables TCP and
  networking, waits for final PID1postgres, and prints only safe failure categories.
- ad2505b:47703961416/47703966354 failed the same initial PG setup, before that fix.
- 83c4e7e:47704173953 Dockerjob146254812845; actual PostgreSQL initialized, real
  executable passed fleet/recovery/wake/private Unix stop and active-lease checks,
  then failed manual drain. The five-second shared Docker client timeout expired
  before Docker's ten-second graceful stop. Fix42dad18 uses20second mutation
  transport and outer stop deadline with explicit SIGTERM/10second grace;
  inspection retains its independent5second deadline. Unconfirmed outcomes
  continue to retain resources/fence rather than claiming success.

Raw logs are not committed; safe local copies:
/tmp/zh-runtime-executable-first-ci.log and /tmp/zh-runtime-executable-second-ci.log.
No test assertion or overload protection was removed to make these scenarios pass.

## Confirmed integration results

- 864530d: runs47704856169/47704862180, all18jobs passed, including actual
  PostgreSQL/Bollard and Unix activity Reserve/Start/Status/Stop/Complete.
- aa928ca:47705553458/47705556790 all18jobs passed after fixing false inventory
  drift. Docker ExposedPorts is a JSON object but Bollard exposes a vector whose
  order can change. Comparison canonicalizes only that set-like field; command,
  entrypoint, environment and bind ordering retain strict checks. Five repeated
  real stopped PHP audits passed. Post-start inspect failure retains reservation
  and uncertainty, never becomes a supposedly safe retry.
- 0710e1a:47705827378/47705832664 all18jobs passed with the sealed full-fleet
  collector and actual PHP plus empty native-SFTP SQLx source.

## Further failures retained

- 42dad18:47704735358/47704730264 and ffc8f72:47705139931/47705144959 failed
  inventory equality before mutation. The ExposedPorts diagnosis above fixed it;
  no drift assertion was removed.
- 1901d46:47706167456/47706172665 rejected added SFTP fixture Isolation. This
  result is not a successful combined-fleet acceptance. Fixture construction was
  changed to exact native Engine JSON rather than loosening its Rust validator.
- 3fa834f:47707356890/47707362883 raw native create HTTP400; 6d1233e:
  47708532341/47708538679 established daemon maxAPI1.48 versus fixture1.53.
  All other jobs, including real private runtimeConfiguration PostgreSQL fixture,
  passed for6d1233e. Logs were classified without printing private JSON/env/keys.
- Inspection of installed Bollard0.21.1 URI construction found that absolute
  URL joining drops the constructor API prefix. b575b58 adds read-only version
  handshake and explicit actual-wire prefix, range1.44..1.53, capped to daemon
  support. Three actual Unix HTTP capture tests and two URI/range unit tests
  passed locally; focused Clippy passed. Incompatible daemon gets only GET/version.
  Real mixed-fleet CI after that change remains pending.

## Provisioning-focused checks — 2026-12-07

Generation-fenced private configuration, pinned image/network identity and
immutable replacement now cover real backend provisioning. Completion rechecks
account/owner/project before atomic publication. Uncertain outcomes preserve
project/storage; restart no longer triggers destructive recovery of interrupted
creation. New publication/store fixture passed real PostgreSQL in6d1233e CI.
Latest local project lifecycle/store tests8/8, backend TypeScript and frontend
TypeScript passed. Tests for the new stale-start admission run in the next CI.
No production service or data changed.

## Final acceptance still required

The HTTP-kind lease is a coordination marker protecting actual PHP; not a real
public gateway request-lifetime integration. The mixed fixture is one PHP and
one initially stopped SFTP; it does not prove dynamic companion operation.
Production service activation, full dynamic inventory/supported image variants,
new private PHP policy consumption, consumer migration, crash recovery of live
operations, backup/restore/rollback and full-stack300site/60minute/soak/HDD tests
remain open. No result here demonstrates physical i5-4440 capacity.

## Approved source follow-up — 2026-12-07

- b575b58:47765138753/47765142993, 7c26a78:47765188833/47765193124 and
  c7ee661:47765351687/47765358702 all19jobs passed. Exact native fixture,
  PHP+stoppedSFTP composition, real SSH rotation, PostgreSQL and browser remained
  enabled. This confirms the API transport correction in the disposable lab.
- 0cd8318:47765659720/47765667079 all19jobs passed, including the new real
  approved PostgreSQL source and actual --audit-approved-php against Docker.
- 8433d6d:47765767920 Dockerjob146450455792 failed AFTER successful positive
  approved audit because rg was absent from runner. The negative policy
  assertion was not weakened: 5ed90eb uses standard grep for the same fixed
  expected rejection. Raw bounded log kept locally at
  /tmp/zh-approved-negative-ci.log; no private fixture contents published.
- ApprovedPhpStartGuard five focused tests passed locally: exact immutable
  recipe/generation drift, fresh desired/version/eligibility, unknown identity,
  constructor validity, concurrency, timeout and query failure. PHP audit8tests
  passed; TypeScript/backend/frontend checks and focused Clippy passed.
- 5ed90eb wires this guard to the actual restricted executable. Its real full
  CI remains pending. It is not a continuous production writer or handoff.

- Confirmed:5ed90eb47765976018/47765984089 and documentation HEADc8866e1
  47766182006/47766188122 all19jobs passed. Approved source, actual fresh start
  guard and negative exact resource-drift test passed without changing protection.
- Follow-up targeted admission replaces all-fleet read on each wake with bounded
  project+owner query. Five local guard tests and focused Clippy passed. Real PG
  regression covers unrelated pending/invalid/missing-bootstrap/orphan metadata,
  target refusal, lock timeout and read-only state; new CI result is pending.
