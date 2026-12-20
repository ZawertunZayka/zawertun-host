#!/usr/bin/env bash
# Real upstream PHP, SFTP, Caddy, Chromium, Fastify and PostgreSQL on loopback.
# docker.sh supplies the isolated real gateway and SFTP root on hosted CI.
set -euo pipefail
umask 077
[[ $EUID != 0 && ${ZAWERTUN_DISPOSABLE_STACK:-} == true ]] || exit 64
here=$(cd "$(dirname "$0")" && pwd -P)
root=$(cd "$here/../.." && pwd -P)
for tool in node caddy initdb pg_ctl openssl; do command -v "$tool" >/dev/null; done
target=127.0.0.1:19092
if [[ -n ${LAB_SFTP_ID:-} ]]; then
 [[ ${CI:-} == true && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${ZAWERTUN_DISPOSABLE_DOCKER_TESTS:-} == 1 ]] || exit 64
 [[ $LAB_SFTP_ID =~ ^[0-9a-f]{64}$ && $LAB_INGRESS =~ ^172[.][0-9]+[.][0-9]+[.][0-9]+$ ]] || exit 64
 target=$LAB_INGRESS:8080
else
 python3 -c 'import asyncssh'
fi
[[ -s $root/apps/frontend/dist/index.html ]]
work=$(mktemp -d /tmp/zsti-net2ftp-XXXXXXXX)
pids=()
cleanup(){
 trap - EXIT
 for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
 wait || true
 if [[ -f $work/db/postmaster.pid ]]; then pg_ctl -D "$work/db" -m fast stop >/dev/null; fi
 rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
cd "$work"
openssl rand -hex 21 >web-password
if [[ -z ${LAB_SFTP_ID:-} ]]; then
 mkdir -p jail/files/sub
 echo 'test' >jail/files/probe.txt
 openssl rand -hex 21 >sftp-password
 zip=$root/docker/net2ftp/net2ftp-v1.4.zip
 echo "5bce714d5d189f3a533bc5bab52ddea4e7fb5b792e1777b29e27fa34f54d0a12  $zip" | sha256sum --check
 unzip -q "$zip"
 python3 "$here/sftp.py" >sftp.log 2>&1 &
 pids+=($!)
 cd net2ftp_v1.4b/files_to_upload
 php "$root/docker/net2ftp/prepare.php"
 for name in settings settings_authorizations; do
  mv "$name.inc.php" "$name.defaults.inc.php"
  sed -e 's/zh-sftp/127.0.0.1/g' -e "s|/run/secrets/sftp-password|$work/sftp-password|g" "$root/docker/net2ftp/$name.inc.php" >"$name.inc.php"
 done
 cp "$root/docker/net2ftp/frame.js" "$work/"
 sed -e 's/zh-sftp/127.0.0.1/g' -e "s|/run/secrets/sftp-password|$work/sftp-password|g" "$root/docker/net2ftp/bootstrap.php" >"$work/pre.php"
 cp "$here/serve.php" "$work/serve.php"
 env -i PATH="$PATH" php -d "open_basedir=$work" -d "upload_tmp_dir=$work" -d display_errors=0 -S 127.0.0.1:19092 "$work/serve.php" >"$work/php.log" 2>&1 &
 pids+=($!)
fi
cd "$work"
initdb -U zawertun -A trust -D db -E UTF8 --locale=C >/dev/null
pg_ctl -D db -l pg.log -o "-h '' -k $work" start
export PG_HOST="$work" LOCAL_ORIGIN=https://localhost:19443 NET2FTP_ENABLED=true AUTH_MODE=legacy
export PG_PASSWORD PG_ADMIN_PASSWORD MYSQL_ROOT_PASSWORD ADMIN_DB_PASSWORD ENCRYPTION_KEY
for key in PG_PASSWORD PG_ADMIN_PASSWORD MYSQL_ROOT_PASSWORD ADMIN_DB_PASSWORD ENCRYPTION_KEY; do
 printf -v "$key" '%s' "$(openssl rand -hex 32)"
done
cd "$root/apps/backend"
node --import tsx --input-type=module -e "$(cat "$here/api.mjs")" >"$work/api.log" 2>&1 &
pids+=($!)
for _ in {1..100}; do [[ -s $work/proxy ]] && break; sleep .1; done
cd "$work"
{
 printf '{\n admin off\n auto_https disable_redirects\n skip_install_trust\n}\nhttps://localhost:19443 {\n bind 127.0.0.1\n tls internal\n'
 sed -E "s/backend:3000/127.0.0.1:19093/g;s/zh-n2f-gateway-[a-f0-9-]+:8080/$target/g" proxy
 printf ' handle /api/* {\n reverse_proxy 127.0.0.1:19093\n }\n handle {\n root * "%s/apps/frontend/dist"\n try_files {path} /index.html\n file_server\n }\n}\n' "$root"
} >Caddyfile
XDG_DATA_HOME=$work/data XDG_CONFIG_HOME=$work/conf caddy run --config Caddyfile >caddy.log 2>&1 &
pids+=($!)
for _ in {1..80}; do [[ -s $work/data/caddy/pki/authorities/local/root.crt ]] && curl --noproxy '*' --cacert "$work/data/caddy/pki/authorities/local/root.crt" --resolve localhost:19443:127.0.0.1 -fsS "$LOCAL_ORIGIN/api/auth/options" -o /dev/null 2>/dev/null && break; sleep .1; done
for pid in "${pids[@]}"; do kill -0 "$pid"; done
cd "$root/tests/browser"
node --input-type=module -e "$(cat "$here/browser.mjs")"
