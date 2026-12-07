FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
RUN apk add --no-cache flock=2.42.3-r1
WORKDIR /app
COPY policy.mjs server.mjs entrypoint.sh ./
ENTRYPOINT ["/bin/sh","/app/entrypoint.sh"]
CMD ["node","server.mjs"]
