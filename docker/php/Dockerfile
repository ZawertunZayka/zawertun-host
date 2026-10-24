FROM php:8.3.36-fpm-alpine
RUN apk add --no-cache nginx && docker-php-ext-install mysqli pdo_mysql && addgroup -g 1000 project && adduser -D -u 1000 -G project -h /var/www/html project
COPY php.ini /usr/local/etc/php/conf.d/hosting.ini
COPY nginx.conf /etc/nginx/nginx.conf
COPY pool.conf /usr/local/etc/php-fpm.d/zz-hosting.conf
USER 1000:1000
WORKDIR /var/www/html
ENV HOME=/var/www/html
EXPOSE 8080
CMD ["/bin/sh","-c","php-fpm -D && exec nginx -e /dev/stderr -g 'daemon off;'"]
