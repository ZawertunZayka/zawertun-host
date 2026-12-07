#!/bin/sh
# Same inode/flock protocol as Rust WriterLock. Never unlink the lock file.
set -eu
umask 077
export LC_ALL=C
[ "$#" -gt 0 ] || { echo 'Runtime writer command required' >&2; exit 64; }
directory=${ZAWERTUN_WRITER_DIRECTORY:-/run/zawertun-writer/private}
case "$directory" in /*) ;; *) echo 'Writer directory must be absolute' >&2; exit 64;; esac
case "$directory/" in */../*|*/./*) echo 'Writer directory must be normalized' >&2; exit 64;; esac
owner=$(id -u)
if [ ! -e "$directory" ] && [ ! -L "$directory" ]; then
  mkdir -m 700 -- "$directory" 2>/dev/null || [ -d "$directory" ]
fi
[ ! -L "$directory" ] && [ -d "$directory" ] &&
  [ "$(stat -c '%u:%a' -- "$directory")" = "$owner:700" ] || {
  echo 'Writer directory must be private and owner-controlled' >&2; exit 77;
}
lock=$directory/docker-writer.lock
if [ ! -e "$lock" ] && [ ! -L "$lock" ]; then
  (set -C; : > "$lock") 2>/dev/null || [ -e "$lock" ]
fi
verify_lock() {
  [ ! -L "$lock" ] && [ -f "$lock" ] &&
    [ "$(stat -c '%u:%a:%h' -- "$lock")" = "$owner:600:1" ]
}
verify_lock || { echo 'Unsafe runtime writer lock' >&2; exit 77; }
# The private directory excludes untrusted replacements. Verify the opened
# inode again after locking, matching Rust's post-open replacement check.
exec 9>>"$lock"
flock -n -E 75 9
verify_lock && [ "$(stat -Lc '%d:%i' -- "/proc/$$/fd/9")" = "$(stat -c '%d:%i' -- "$lock")" ] || {
  echo 'Runtime writer lock was replaced' >&2; exit 77;
}
# FD9 survives exec; process exit releases the kernel lease. No resident wrapper
# daemon or stale PID file. A crash does NOT establish Docker/session quiescence.
exec "$@"
