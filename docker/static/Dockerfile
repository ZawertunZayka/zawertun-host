FROM nginx:alpine
RUN addgroup -g 1000 project && adduser -D -u 1000 -G project -h /var/www/html project
COPY nginx.conf /etc/nginx/nginx.conf
USER 1000:1000
WORKDIR /var/www/html
ENV HOME=/var/www/html
EXPOSE 8080
CMD ["nginx","-g","daemon off;"]
