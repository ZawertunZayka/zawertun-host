#!/bin/sh
set -eu
if [ ! -f /keys/ssh_host_ed25519_key ]; then ssh-keygen -q -t ed25519 -N '' -f /keys/ssh_host_ed25519_key; fi
chmod 755 /keys
printf '%s\n' "$PUBLIC_KEY" > /keys/authorized_keys
chmod 644 /keys/authorized_keys
exec /usr/sbin/sshd -D -e
