FROM alpine:3.22
RUN apk add --no-cache openssh-server && addgroup -g 1000 project && adduser -D -u 1000 -G project -h /files project && passwd -d project && mkdir -p /srv/files /keys /run/sshd
COPY sshd_config /etc/ssh/sshd_config
COPY start.sh /start.sh
RUN chmod 755 /start.sh
CMD ["/start.sh"]
