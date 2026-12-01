#!/bin/sh
set -eu
password_file=/run/secrets/sftp-password
test -r "$password_file"
if [ ! -f /keys/ssh_host_ed25519_key ]; then ssh-keygen -q -t ed25519 -N '' -f /keys/ssh_host_ed25519_key; fi
chmod 0700 /keys
chmod 0600 /keys/ssh_host_ed25519_key
# Authentication data lives in bounded memory while the image remains read-only.
install -d -m 700 /run/auth
umask 077
encrypted=$(openssl passwd -6 -stdin < "$password_file")
awk -F: -v encrypted="$encrypted" 'BEGIN { OFS=":" } $1=="net2ftp" { $2=encrypted } { print }' /etc/shadow.template > /run/auth/shadow
exec /usr/sbin/sshd -D -e
