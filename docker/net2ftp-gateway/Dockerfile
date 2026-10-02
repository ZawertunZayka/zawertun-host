FROM nginx:alpine
COPY nginx.conf.template /etc/nginx/net2ftp.conf.template
COPY entrypoint.sh /entrypoint.sh
RUN chmod 0555 /entrypoint.sh
USER nginx
EXPOSE 8080
ENTRYPOINT ["/entrypoint.sh"]
