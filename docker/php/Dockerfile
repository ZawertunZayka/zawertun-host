FROM php:8.3.36-fpm-alpine@sha256:f9804e0c991b5b339d6fa4fab9edf3c9c9ae68048fb1017cb6dea6265ccef054
RUN apk add --no-cache nginx && docker-php-ext-install mysqli pdo_mysql && addgroup -g 1000 project && adduser -D -u 1000 -G project -h /var/www/html project
COPY php.ini /usr/local/etc/php/conf.d/hosting.ini
COPY nginx.conf /etc/nginx/nginx.conf
COPY pool.conf /usr/local/etc/php-fpm.d/zz-hosting.conf
ARG WORDPRESS_ENABLED=false
RUN --mount=type=bind,source=wordpress,target=/tmp/wordpress \
    set -eu; case "$WORDPRESS_ENABLED" in \
    true) cd /tmp/wordpress; sha256sum -c SHA256SUMS; \
          read -r digest archive < SHA256SUMS; unzip -q "$archive" -d /usr/local/share; \
          mv /usr/local/share/wordpress /usr/local/share/zsti-wordpress; \
          test -f /usr/local/share/zsti-wordpress/wp-load.php ;; \
    false) ;; *) exit 1 ;; esac
LABEL zawertun.wordpress="$WORDPRESS_ENABLED"
COPY install-wordpress.php /usr/local/lib/zsti-install-wordpress.php
USER 1000:1000
WORKDIR /var/www/html
ENV HOME=/var/www/html
EXPOSE 8080
CMD ["/bin/sh","-c","php-fpm -D && exec nginx -e /dev/stderr -g 'daemon off;'"]
