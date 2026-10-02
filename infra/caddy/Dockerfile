FROM node:22-alpine AS frontend
WORKDIR /app
COPY apps/frontend/package*.json ./
RUN npm ci --no-fund --no-audit
COPY apps/frontend/ ./
RUN npm run build
FROM caddy:2.11-alpine
COPY --from=frontend /app/dist /srv/frontend
CMD ["caddy","run","--config","/etc/caddy/Caddyfile","--adapter","caddyfile"]
