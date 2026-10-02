# Telegram administration bot

The bot runs as an optional, isolated Compose service. It can only call the backend's narrow internal API; it has no public port, Docker socket, database credentials, or project files. Only the configured Telegram owner ID in a private chat is authorized.

## Credentials and start

Keep `TELEGRAM_BOT_TOKEN`, `TELEGRAM_OWNER_ID`, `TELEGRAM_INTERNAL_API_SECRET`, and `SKARBNIK_DB_NAME` in `/opt/zawertun-host/.env` (mode `0600`). Never put them in Git, command arguments, screenshots, or logs. `.env` and `.env.*` are ignored; `.env.example` contains blank values only.

The production values have been installed. Start the bot profile from `/opt/zawertun-host`:

```sh
docker compose --profile telegram up -d --build telegram-bot
docker compose ps telegram-bot backend
```

Open the bot's existing Telegram conversation and send `/start`; Telegram does not permit a bot to initiate a new conversation. Then send `/status` to verify the private owner path.

## Commands

- `/status` — account, project, running and stopped counts.
- `/users [query]` — bounded user list.
- `/user <username>` — account state and project domains/runtime/status.
- `/ban <username> <duration|permanent> [reason]` — asks for confirmation, then blocks login, revokes sessions and stops that user's project and SFTP containers. Durations: `30m`, `12h`, `7d`, up to 365 days.
- `/unban <username>` — permits login again; stopped containers remain stopped.
- `/role <username> admin|user` — asks for confirmation and protects the last administrator.

Host and Skarbnik failed-login alerts contain only source, time window, and aggregate count. They never contain the submitted login, password, IP, or request body. The bot acknowledges each batch only after Telegram accepts it, so a delivery failure can be retried.

## Operations and rollback

Inspect only service state and logs; the bot intentionally emits generic errors and does not log Bot API URLs or credentials:

```sh
docker compose ps telegram-bot backend
docker compose logs --tail=100 telegram-bot backend
```

Stop the bot without affecting Host, Caddy, Tunnel, databases, or user projects:

```sh
docker compose stop telegram-bot
```

To disable bot access, stop the service and remove its three Telegram settings from `.env` using a protected editor. Do not print the file to a terminal. The Skarbnik import setting can remain if login-event collection should continue for later delivery.

Database migrations are additive. Rollback is to stop only `telegram-bot`; Host ban enforcement and sanitized event collection remain active, and unban/ban expiry never auto-starts a project. Restore backed up application files only if a code rollback is required.

## Privacy and limits

Commands are processed via outbound long polling; no inbound port or webhook is created. Owner authorization is repeated in the backend through a constant-time bearer check. The Telegram owner ID is not a Host account ID. This first version has no finance commands and does not show or edit PostgreSQL data. Failed-login notifications are counts only.
