FROM php:8.3-fpm-alpine@sha256:1180fcd9c96923142c08b3bb6b7fac865dbf3c802fc9f42982e5323aedee97a8
WORKDIR /var/www/html
RUN apk add --no-cache nginx unzip
COPY net2ftp-v1.4.zip /tmp/net2ftp-v1.4.zip
RUN printf '%s  %s\n' '5bce714d5d189f3a533bc5bab52ddea4e7fb5b792e1777b29e27fa34f54d0a12' /tmp/net2ftp-v1.4.zip | sha256sum -c - \
 && mkdir -p /tmp/net2ftp \
 && unzip -q /tmp/net2ftp-v1.4.zip -d /tmp/net2ftp \
 && cp -a /tmp/net2ftp/net2ftp_v1.4b/files_to_upload/. /var/www/html/ \
 && mv settings.inc.php settings.defaults.inc.php \
 && mv settings_authorizations.inc.php settings_authorizations.defaults.inc.php \
 && rm -rf /tmp/net2ftp /tmp/net2ftp-v1.4.zip \
 && mkdir -p /var/www/html/temp /var/www/html/logs /tmp/php-sessions /tmp/upload /tmp/nginx/client /tmp/nginx/fastcgi /tmp/nginx/proxy \
 && chown -R www-data:www-data /var/www/html/temp /var/www/html/logs /tmp/php-sessions /tmp/upload /tmp/nginx
COPY prepare.php /tmp/prepare.php
RUN php /tmp/prepare.php && rm /tmp/prepare.php
COPY php.ini /usr/local/etc/php/conf.d/99-zawertun.ini
COPY settings.inc.php /var/www/html/settings.inc.php
COPY settings_authorizations.inc.php /var/www/html/settings_authorizations.inc.php
COPY frame.js /usr/local/lib/frame.js
COPY bootstrap.php /usr/local/lib/net2ftp-bootstrap.php
COPY nginx.conf.template /etc/nginx/nginx.conf.template
COPY fpm.conf /usr/local/etc/php-fpm.d/zz-net2ftp.conf
COPY entrypoint.sh /usr/local/bin/net2ftp-entrypoint
RUN chmod 0555 /usr/local/bin/net2ftp-entrypoint \
 && chmod -R a-w /var/www/html \
 && chmod -R u+w /var/www/html/temp /var/www/html/logs
USER www-data
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/net2ftp-entrypoint"]
