# Autostart

`zawertun-host.service` is enabled in `multi-user.target`. It runs `docker compose up -d` from `/opt/zawertun-host` after Docker and network-online are ready. Its stop action stops the Compose stack cleanly. The `zawertun-cloudflared.service` drop-in requires and starts after `zawertun-host.service`, so the local Caddy origin is brought up first.

Compose-managed services use Docker's `unless-stopped` restart policy. Project and SFTP containers created by the backend use the same policy. A project intentionally stopped in the panel stays stopped; projects that were running before host shutdown start again with Docker.

Check status:

```sh
sudo systemctl status zawertun-host zawertun-cloudflared --no-pager
cd /opt/zawertun-host && docker compose ps
```

Restart the platform stack:

```sh
sudo systemctl restart zawertun-host
```

The existing service file and Compose file were backed up before installation under `/opt/zawertun-host/backups/`.
