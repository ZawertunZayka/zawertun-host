FROM node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS frontend
WORKDIR /app
ARG VITE_SPONSOR_TITLE=""
ARG VITE_SPONSOR_DESCRIPTION=""
ARG VITE_SPONSOR_URL=""
ARG VITE_SPONSOR_LABEL=""
ARG VITE_DONATION_BLIK_PHONE=""
COPY apps/frontend/package*.json ./
RUN npm ci --no-fund --no-audit
COPY apps/frontend/ ./
COPY apps/backend/src/storageQuota.ts /backend/src/storageQuota.ts
RUN npm run build
FROM caddy:2.11-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
COPY --from=frontend /app/dist /srv/frontend
CMD ["caddy","run","--config","/etc/caddy/Caddyfile","--adapter","caddyfile"]
