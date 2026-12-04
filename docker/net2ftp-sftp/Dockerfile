FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN apk add --no-cache openssh-server openssl \
 && addgroup -g 1000 project \
 && adduser -D -u 1000 -G project -h /files project \
 && printf 'net2ftp:x:1000:1000:Net2FTP:/files:/sbin/nologin\n' >> /etc/passwd \
 && printf 'net2ftp:!:1:0:99999:7:::\n' >> /etc/shadow \
 && mkdir -p /srv/files /keys /run/sshd /run/secrets \
 && chmod 0755 /srv /srv/files \
 && mv /etc/shadow /etc/shadow.template \
 && ln -s /run/auth/shadow /etc/shadow
COPY sshd_config /etc/ssh/sshd_config
COPY start.sh /start.sh
RUN chmod 0555 /start.sh
USER root
EXPOSE 2222
ENTRYPOINT ["/start.sh"]
