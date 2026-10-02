FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-fund --no-audit
COPY src ./src
CMD ["node","--import","tsx","src/server.ts"]
