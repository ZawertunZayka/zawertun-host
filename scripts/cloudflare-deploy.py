#!/usr/bin/env python3
"""Idempotently provision only the Zawertun Host Cloudflare Tunnel routes."""
import json
import pathlib
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

API = "https://api.cloudflare.com/client/v4"
DOMAIN = "zawertun.com"
TUNNEL_NAME = "zawertun-host"


def dotenv(path):
    values = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip("\"'")
    return values


def api(token, method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        API + path,
        data=data,
        method=method,
        headers={
            "Authorization": "Bearer " + token,
            "Content-Type": "application/json",
            "User-Agent": "zawertun-host-deployer/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            result = json.loads(response.read())
    except urllib.error.HTTPError as error:
        # Never echo request headers or API response bodies into logs.
        raise RuntimeError(f"Cloudflare API request failed (HTTP {error.code})") from None
    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError("Cloudflare API connection failed") from None
    if not result.get("success"):
        raise RuntimeError("Cloudflare API rejected a request; check token permissions")
    return result.get("result")


def main():
    source = pathlib.Path("/root/.secrets/cloudflare")
    env_path = pathlib.Path("/opt/zawertun-host/.env")
    secrets = dotenv(source)
    token = secrets.get("CLOUDFLARE_API_TOKEN", "")
    zone_hint = secrets.get("CLOUDFLARE_ZONE", "")
    if not token or not zone_hint:
        raise RuntimeError("Credentials file is missing expected fields")

    zones = api(token, "GET", "/zones?" + urllib.parse.urlencode({"name": DOMAIN, "per_page": 50}))
    zone = next((item for item in zones if item.get("name") == DOMAIN), None)
    if not zone:
        raise RuntimeError("The requested zone was not found in this Cloudflare account")
    if zone_hint not in (DOMAIN, zone.get("id")):
        raise RuntimeError("Credentials refer to another DNS zone; stopped without changes")
    zone_id = zone["id"]
    account_id = zone.get("account", {}).get("id")
    if not account_id:
        raise RuntimeError("The zone has no accessible Cloudflare account")

    query = urllib.parse.urlencode({"is_deleted": "false", "per_page": 100})
    tunnels = api(token, "GET", f"/accounts/{account_id}/cfd_tunnel?{query}")
    matches = [item for item in tunnels if item.get("name") == TUNNEL_NAME and not item.get("deleted_at")]
    if len(matches) > 1:
        raise RuntimeError("Multiple tunnels have the requested name; stopped")
    if matches:
        tunnel = matches[0]
        if tunnel.get("config_src") != "cloudflare":
            raise RuntimeError("The named tunnel is not remotely managed; stopped")
    else:
        tunnel = api(
            token,
            "POST",
            f"/accounts/{account_id}/cfd_tunnel",
            {"name": TUNNEL_NAME, "config_src": "cloudflare"},
        )
    tunnel_id = tunnel["id"]
    tunnel_host = tunnel_id + ".cfargotunnel.com"

    # Snapshot the remotely managed ingress and DNS records before changing
    # them. The snapshot intentionally contains no API or tunnel token.
    snapshot = {
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "tunnel_id": tunnel_id,
        "configuration": api(
            token,
            "GET",
            f"/accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations",
        ),
        "dns": {},
    }
    for hostname in (
        DOMAIN,
        "host." + DOMAIN,
        "db." + DOMAIN,
        "*." + DOMAIN,
        "*.host." + DOMAIN,
        "db.host." + DOMAIN,
    ):
        snapshot["dns"][hostname] = api(
            token,
            "GET",
            f"/zones/{zone_id}/dns_records?"
            + urllib.parse.urlencode({"name": hostname, "per_page": 100}),
        )
    backup_dir = pathlib.Path("/opt/zawertun-host/backups/cloudflare")
    backup_dir.mkdir(parents=True, exist_ok=True)
    snapshot_path = backup_dir / (
        "before-root-wildcard-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + ".json"
    )
    snapshot_path.write_text(json.dumps(snapshot, indent=2) + "\n")
    snapshot_path.chmod(0o600)

    # Exact dashboard and database routes precede the project wildcard.
    ingress = [
        {
            "hostname": "host." + DOMAIN,
            "service": "http://127.0.0.1:80",
            "originRequest": {"httpHostHeader": "panel-internal"},
        },
        {"hostname": "db." + DOMAIN, "service": "http://127.0.0.1:80"},
        {"hostname": DOMAIN, "service": "http://127.0.0.1:80"},
        {"hostname": "*." + DOMAIN, "service": "http://127.0.0.1:80"},
        {"service": "http_status:404"},
    ]
    api(
        token,
        "PUT",
        f"/accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations",
        {"config": {"ingress": ingress}},
    )

    records = [
        (DOMAIN, "Zawertun main project"),
        ("host." + DOMAIN, "Zawertun Host panel"),
        ("db." + DOMAIN, "Zawertun Host phpMyAdmin"),
        ("*." + DOMAIN, "Zawertun Host project wildcard"),
    ]
    for hostname, comment in records:
        current = api(
            token,
            "GET",
            f"/zones/{zone_id}/dns_records?"
            + urllib.parse.urlencode({"name": hostname, "per_page": 100}),
        )
        # Keep TXT/MX and other record types; replace only conflicting address
        # or CNAME records at the two exact hostnames requested by the owner.
        for record in current:
            if record.get("type") not in ("A", "AAAA", "CNAME"):
                continue
            wanted = (
                record.get("type") == "CNAME"
                and record.get("content", "").rstrip(".").lower() == tunnel_host.lower()
                and record.get("proxied") is True
            )
            if wanted:
                continue
            api(token, "DELETE", f"/zones/{zone_id}/dns_records/{record['id']}")
        if any(
            item.get("type") == "CNAME"
            and item.get("content", "").rstrip(".").lower() == tunnel_host.lower()
            and item.get("proxied") is True
            for item in current
        ):
            continue
        api(
            token,
            "POST",
            f"/zones/{zone_id}/dns_records",
            {
                "type": "CNAME",
                "name": hostname,
                "content": tunnel_host,
                "proxied": True,
                "ttl": 1,
                "comment": comment,
            },
        )

    # Retire the previous nested hostnames, without touching unrelated records.
    for hostname in ("*.host." + DOMAIN, "db.host." + DOMAIN):
        current = api(
            token,
            "GET",
            f"/zones/{zone_id}/dns_records?"
            + urllib.parse.urlencode({"name": hostname, "per_page": 100}),
        )
        for record in current:
            if record.get("type") in ("A", "AAAA", "CNAME"):
                api(token, "DELETE", f"/zones/{zone_id}/dns_records/{record['id']}")

    tunnel_token = api(token, "GET", f"/accounts/{account_id}/cfd_tunnel/{tunnel_id}/token")
    if not isinstance(tunnel_token, str) or not tunnel_token.startswith("eyJ"):
        raise RuntimeError("Cloudflare returned an invalid tunnel token")

    # Keep the connector credential out of argv, shell history, Compose output,
    # and the daemon's environment (it receives only its own token).
    connector_env = pathlib.Path("/opt/zawertun-host/.env.cloudflared")
    connector_env.write_text("TUNNEL_TOKEN=" + tunnel_token + "\n")
    connector_env.chmod(0o600)

    print(f"Tunnel ready: {TUNNEL_NAME} ({tunnel_id})")
    print(f"Zone type: {zone.get('type', 'unknown')}; zone status: {zone.get('status', 'unknown')}")
    print("Routes configured: apex project, host panel, db phpMyAdmin, and one-label project wildcard")
    print("DNS configured: proxied CNAMEs for apex, host, db, and *.zawertun.com to this tunnel")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
