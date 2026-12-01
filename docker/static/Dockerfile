FROM nginx:alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae
RUN addgroup -g 1000 project && adduser -D -u 1000 -G project -h /var/www/html project
COPY nginx.conf /etc/nginx/nginx.conf
USER 1000:1000
WORKDIR /var/www/html
ENV HOME=/var/www/html
EXPOSE 8080
CMD ["nginx","-g","daemon off;"]
