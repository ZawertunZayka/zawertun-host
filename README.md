# Zawertun Host

Zawertun Host is a learning hosting panel for isolated PHP and static projects, with a Fastify backend, PostgreSQL platform data, shared MariaDB, Caddy routing, and a React frontend.

## Local development

Install the frontend and backend dependencies, copy `.env.example` to a protected `.env`, set the required platform secrets, then run `docker compose up -d --build`. Do not commit `.env` or project data. The backend checks and test suites run with:

```sh
cd apps/backend
npm run check
npm test
```

The optional owner-only Telegram administration bot, its commands, privacy boundaries, and rollback steps are documented in [docs/TELEGRAM_BOT.md](docs/TELEGRAM_BOT.md).
