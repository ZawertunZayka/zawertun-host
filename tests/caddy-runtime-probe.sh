#!/bin/sh
# Runs inside the disposable Caddy image. No external network or Docker access.
set -eu
test ! -e /run/zh-gateway/control.sock
test ! -e /run/zh-gateway/http.sock
test ! -e /var/run/docker.sock
caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/tmp/caddy.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
# Readiness requests use an unrelated host and never enter PHP.
for i in $(seq 1 50); do
  kill -0 "$pid" || { tail -5 /tmp/caddy.log; exit 1; }
  wget -T 1 -O /dev/null http://127.0.0.1:8080/ 2>/tmp/ready && break
  sleep .1
done
if [ "$1" = absent ] || [ "$1" = blocked ]; then
  # BusyBox wget hides response headers on HTTP errors.
  { printf 'GET / HTTP/1.1\r\nHost: ci-php-lab.example.test\r\nConnection: close\r\n\r\n'; sleep 1; } |
    nc -w 5 127.0.0.1 8080 > /tmp/response
  tr -d '\r' </tmp/response | sed '/^$/q' > /tmp/headers
  if [ "$1" = absent ]; then
    grep -Eq '^HTTP/[0-9.]+ 503 ' /tmp/headers
    grep -iq '^Retry-After: 5$' /tmp/headers
  else
    test -S /run/zh-gateway/gateway.sock
    grep -Eq '^HTTP/[0-9.]+ 404 ' /tmp/headers
    grep -Fq 'Projekt jest niedostępny.' /tmp/response
    if grep -Fq 'ZSTI Docker lab OK' /tmp/response; then exit 1; fi
  fi
else
  test "$1" = ready
  test -S /run/zh-gateway/gateway.sock
  wget -T 50 -S --header 'Host: ci-php-lab.example.test' -O /tmp/response http://127.0.0.1:8080/ 2>/tmp/headers
  grep -Eq 'HTTP/[0-9.]+ 200' /tmp/headers
  test "$(cat /tmp/response)" = 'ZSTI Docker lab OK'
fi
grep -iq 'Cache-Control: private, no-store' /tmp/headers
echo "private_caddy_probe=$1"
