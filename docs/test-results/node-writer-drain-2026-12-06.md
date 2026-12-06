# Node broker accepted-work drain

Base:09ad5f6; implementation revision pending. No production changes.

Local Arch Linux / i5-12450H:36 broker tests passed, including13 new deterministic tests. Real Unix HTTP fixtures verify client disconnect does not finish an accepted mutation; headers alone do not release drain; premature mutation response remains uncertain after a successful GET; pipelined new requests get503; upgraded sockets remain live; exec Running=true prevents drain until independently false; malformed inspection is sticky; accepted Caddy start re-enters exec tracking after earlier false inspection;255+one pending exec reservation rejects the next creation; stale inspect cannot remove a newer dispatch epoch; false state cannot remove an in-flight start/transport; response completion invalidates observations made during dispatch; actual Caddy start response lifecycle keeps tracking through body end. The older Caddy test stub was updated to a real PassThrough response when lifecycle tracking was added; its tracking assertion remains enabled. Existing policy and package-build tests remain enabled. Rust/backend/frontend sources unchanged in this batch.

Actual production entrypoint now uses broker.shutdown(server). Timer intentionally remains referenced while waiting or uncertain, retaining process/flock. No timeout converts uncertainty into success. External SIGKILL, Docker stop grace timeout, daemon restart, inherited descriptors and external runtime restart policies still require independent Rust recovery. This is necessary graceful shutdown bookkeeping, not a sufficient handoff proof. It must not enable an experimental Rust writer on production.

Disposable GitHub Docker lab preserves SIGKILL137 exclusion regression and adds idle SIGTERM exit0, lease reacquisition and completed ping. It does not claim pending real Docker mutation or terminal process drain has been tested in that image; those interleavings currently use fake Unix Docker responses. No full300-site, HDD, soak or OS installation conclusion follows.

Reproduce local: node --test apps/runtime/test/*.test.mjs . Real image only on explicitly opted-in disposable GitHub runner: ZAWERTUN_DISPOSABLE_DOCKER_TESTS=1 bash scripts/test-runtime-writer.sh . CI result pending.

Rollback: deploy the previous broker image only after independent quiescence/recovery; retain shared writer directory and existing data. The previous graceful shutdown did not track these lifetimes, so image rollback cannot itself prove safe handoff. No database migration or quota change in this batch.
