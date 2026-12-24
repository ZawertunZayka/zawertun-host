#!/bin/sh
set -eu
project_id="${PROJECT_ID:?PROJECT_ID is required}"
case "$project_id" in *[!a-f0-9-]*|'') echo 'Invalid project id' >&2; exit 1;; esac
ingress_ip="$(awk '$1 !~ /^127\./ && $1 !~ /:/ { split($1, a, "/"); print a[1]; exit }' /etc/hosts)"
case "$ingress_ip" in *.*) ;; *) echo 'Ingress address unavailable' >&2; exit 1;; esac
printf '%s\n' "$ingress_ip" >/tmp/ingress-ip
sed -e "s|__INGRESS_IP__|$ingress_ip|g" -e "s|__PROJECT_ID__|$project_id|g" /etc/nginx/net2ftp.conf.template > /tmp/nginx.conf
nginx -e /dev/stderr -t -c /tmp/nginx.conf
exec nginx -e /dev/stderr -c /tmp/nginx.conf -g 'daemon off;'
