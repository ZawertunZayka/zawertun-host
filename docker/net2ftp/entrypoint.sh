#!/bin/sh
set -eu
PROJECT_PATH="${PROJECT_PATH:?PROJECT_PATH is required}"
case "$PROJECT_PATH" in /_net2ftp/*) ;; *) echo 'Invalid proxy path' >&2; exit 1;; esac
mkdir -p /tmp/php-sessions /tmp/upload /tmp/nginx/client /tmp/nginx/fastcgi /tmp/nginx/proxy /tmp/php-conf
chmod 0700 /tmp/php-sessions /tmp/upload /tmp/php-conf
printf 'session.name=ZHNet2Ftp\nsession.cookie_path=%s/\n' "$PROJECT_PATH" > /tmp/php-conf/tenant.ini
chmod 0400 /tmp/php-conf/tenant.ini
export PHP_INI_SCAN_DIR=/usr/local/etc/php/conf.d:/tmp/php-conf
sed "s|__PROJECT_PATH__|$PROJECT_PATH|g" /etc/nginx/nginx.conf.template > /tmp/nginx.conf
php-fpm -D
exec nginx -e /dev/stderr -c /tmp/nginx.conf -g 'daemon off;'
