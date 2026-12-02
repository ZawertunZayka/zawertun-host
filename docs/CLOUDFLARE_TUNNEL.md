# Cloudflare Tunnel — Zawertun Host

Tunnel `zawertun-host` is configured as an outbound connector. No router port forwarding is used and no server IP A record is required. The connector runs as a systemd service and exposes only Caddy HTTP on loopback; SSH, MariaDB, PostgreSQL, Docker API and SFTP are not routed through HTTP ingress.

## Public routes

| Hostname | Destination | Origin Host behavior |
|---|---|---|
| `zawertun.com` | Caddy redirect to `https://www.zawertun.com` | Preserved |
| `www.zawertun.com` | Caddy panel on `127.0.0.1:80` via wildcard Tunnel route | Preserved |
| `host.zawertun.com` | Caddy redirect to `https://www.zawertun.com` | Rewritten to `panel-internal` |
| `db.zawertun.com` | Caddy, then shared phpMyAdmin | Preserved |
| `pgadmin.zawertun.com` | Caddy, then internal Adminer for PostgreSQL | Preserved |
| `*.zawertun.com` | Caddy, then the matching project container | Preserved |

The exact `host`, `db`, apex, and `pgadmin` rules are ordered before project routes. `www` uses the wildcard DNS and Tunnel rule, with an explicit Caddy panel route. `pgadmin` is a reserved service hostname; projects use other `projectname.zawertun.com` names. The old `*.host.zawertun.com` scheme is retired.

The DNS zone uses proxied CNAME records for the apex, `host`, `db`, and `*`, each pointing to the `zawertun-host` tunnel. `www` is covered by the wildcard record unless an exact record is present. No A record points at the mobile network address. Cloudflare Full zone Universal SSL covers the apex and first-level hostnames used here; this setup does not require Advanced Certificate Manager or another paid certificate feature.

## Connector service

The tunnel token is kept in `/opt/zawertun-host/.env.cloudflared`, mode `0600`, and is not stored in Git. The systemd service `zawertun-cloudflared.service` is enabled at boot and runs with a dynamic unprivileged system user. Its systemd drop-in requires `zawertun-host.service`, which starts Docker Compose first so Caddy is available before the Tunnel routes traffic. The platform unit and drop-in sources are in `infra/systemd/`. Check them with:

```sh
sudo systemctl status zawertun-cloudflared --no-pager
sudo journalctl -u zawertun-cloudflared -n 50 --no-pager
```

## SFTP

HTTP Tunnel ingress does not publish arbitrary SFTP ports. Project SFTP remains key-only and loopback-bound. Remote SFTP requires a separately configured private path such as Cloudflare Access TCP with WARP; host SSH is never routed by this tunnel.
