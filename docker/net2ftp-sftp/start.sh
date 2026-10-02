#!/bin/sh
set -eu
password_file=/run/secrets/sftp-password
test -r "$password_file"
if [ ! -f /keys/ssh_host_ed25519_key ]; then ssh-keygen -q -t ed25519 -N '' -f /keys/ssh_host_ed25519_key; fi
chmod 0700 /keys
chmod 0600 /keys/ssh_host_ed25519_key
printf 'net2ftp:%s\n' "$(cat "$password_file")" | chpasswd
exec /usr/sbin/sshd -D -e
