FROM nginx:alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae
COPY nginx.conf.template /etc/nginx/net2ftp.conf.template
COPY entrypoint.sh /entrypoint.sh
RUN chmod 0555 /entrypoint.sh
USER nginx
EXPOSE 8080
HEALTHCHECK --start-period=12s --start-interval=1s --interval=2m --timeout=3s --retries=3 \
  CMD test "$(/bin/busybox wget -T 2 -qO- "http://$(cat /tmp/ingress-ip):8080/_net2ftp/$PROJECT_ID/_ready")" = ready
ENTRYPOINT ["/entrypoint.sh"]
