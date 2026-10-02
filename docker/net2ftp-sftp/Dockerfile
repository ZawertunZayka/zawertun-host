FROM alpine:3.22
RUN apk add --no-cache openssh-server \
 && addgroup -g 1000 project \
 && adduser -D -u 1000 -G project -h /files project \
 && printf 'net2ftp:x:1000:1000:Net2FTP:/files:/sbin/nologin\n' >> /etc/passwd \
 && printf 'net2ftp:!:1:0:99999:7:::\n' >> /etc/shadow \
 && mkdir -p /srv/files /keys /run/sshd /run/secrets \
 && chmod 0755 /srv /srv/files
COPY sshd_config /etc/ssh/sshd_config
COPY start.sh /start.sh
RUN chmod 0555 /start.sh
USER root
EXPOSE 2222
ENTRYPOINT ["/start.sh"]
