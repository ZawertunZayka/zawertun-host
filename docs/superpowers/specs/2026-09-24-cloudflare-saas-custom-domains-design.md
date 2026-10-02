# Zawertun Host — Cloudflare for SaaS Custom Domains

## Goal and boundaries

Let a project owner connect up to two customer-owned hostnames to one project. Cloudflare for SaaS manages domain validation and edge certificates. The existing Cloudflare Tunnel remains the only public origin path; Caddy routes an external hostname only to the project that owns a fully verified custom-domain row. Unknown, pending, disabled, deleting, or removed hostnames return 404.

Do not change existing Tunnel routes, public listener ports, SSH, firewall, project container isolation, or the existing `*.zawertun.com` project-routing behavior. Do not purchase or enable paid Cloudflare products. Never send Cloudflare credentials to the browser, persist them in PostgreSQL, log them, or put them in source control.

## Findings from the read-only audit

- Existing application code dynamically rebuilds exact Caddy site blocks from project slugs; the catch-all Caddy site returns 404. The `domains` table currently contains a simple hostname and `verified` flag, so custom-domain lifecycle state belongs in a separate table.
- `docs/CLOUDFLARE_TUNNEL.md` documents an active `*.zawertun.com` Tunnel route to Caddy. The systemd Tunnel service is active. DNS lookups for `customers.zawertun.com` and `proxy-fallback.zawertun.com` return Cloudflare edge IPs; because the records are proxied, public DNS alone cannot distinguish an exact record from wildcard coverage.
- Read-only check on 2026-09-24 found that the existing Account API Token is active through `GET /accounts/{account_id}/tokens/verify` (HTTP 200). The zone lookup provides the Account ID; the account ID and token are not printed. DNS record read access succeeds. Cloudflare Custom Hostnames returns HTTP 403 / code 1404 because no quota is allocated for the zone/account; fallback-origin returns HTTP 401 / code 1456 because SSL for SaaS is not enabled for this zone. No Cloudflare setting or DNS record was changed.
- No separate `/root/.secrets/cloudflare_saas` token file exists. A real customer-domain test hostname has not been authorized yet.
- Cloudflare documentation says SaaS must be enabled for the zone, fallback origin must reference a proxied DNS record, and hostname activation, SSL activation, and customer DNS are independent readiness checks. The Free plan currently includes 100 Custom Hostnames, with overage pricing above that. The platform hard ceiling remains 90 and must never be raised automatically.

## Architecture

### Cloudflare provider boundary

Add a server-only Cloudflare API client with an injected HTTP transport. It will support listing Custom Hostnames, create/get/delete Custom Hostname, get/set fallback origin, list relevant zone DNS records, and verify ownership/SSL state. It will use a distinct `CLOUDFLARE_SAAS_API_TOKEN` scoped only to the `zawertun.com` zone. API responses and errors are normalized to bounded error codes; request authorization headers, response dumps, and tokenized values are never logged.

The backend fails closed when the SaaS token or zone configuration is absent. Cloudflare timeouts/5xx keep the last observed state and do not enable a route or delete a hostname. Retries use bounded exponential backoff. Admin-visible errors are sanitized categories with timestamps.

Required token scopes are zone-scoped: **SSL and Certificates Edit**, **DNS Read and Edit**, and **Zone Read**. The first scope manages SaaS hostnames/fallback origin; DNS scopes inspect/create only the two platform records; Zone Read allows safe zone identity lookup. This is a separate token from the existing Tunnel/DNS credential. No Cloudflare API token is stored in PostgreSQL.

### DNS and Tunnel path

After API access and existing SaaS hostname/fallback state have been inspected, ensure these records exist as proxied records without editing unrelated DNS:

```text
proxy-fallback.zawertun.com  CNAME  <existing tunnel target>  Proxied
customers.zawertun.com       CNAME  proxy-fallback.zawertun.com  Proxied
```

The fallback-origin API points to `proxy-fallback.zawertun.com`. A customer points a hostname to `customers.zawertun.com`. Exact DNS records, if added, target the already-running Tunnel and take precedence over the current wildcard DNS. Before setting/changing the fallback, list existing SaaS hostnames and preserve any existing fallback already in use; if the zone has unrelated SaaS customers or an unexpected fallback, stop and request explicit approval.

The existing wildcard Tunnel route should deliver these hostnames to Caddy. This will be proven with the explicitly authorized test domain before enabling live onboarding. Caddy receives the original HTTP Host and matches it against exact configured Caddy site addresses; it must not route based on arbitrary `X-Forwarded-Host` values. The origin remains loopback/Tunnel-only.

### Persistence and readiness

Create an additive PostgreSQL `custom_domains` table with UUID, normalized hostname (unique, lowercase IDNA ASCII), project/user ownership, Cloudflare hostname ID (unique), lifecycle state, Cloudflare hostname status, SSL status, DNS status, public validation-record instructions, primary flag, creation/update/check/verification timestamps, and sanitized last error. Add indexes for user/project/state. A migration must preserve all existing project domains.

Use explicit lifecycle states for pending ownership, pending DNS, pending SSL, active, error, disabled, and deleting. Cloudflare ownership verification (TXT or supported HTTP proof), SSL DCV records, and the customer's CNAME/ALIAS target instructions are shown as distinct steps. A hostname becomes active only when all are true:

1. Cloudflare `result.status === "active"`.
2. Cloudflare `result.ssl.status === "active"`.
3. The customer's DNS resolves to the configured SaaS CNAME target (or a supported apex-flattening target); private, loopback, link-local, or otherwise invalid answers are rejected.
4. The hostname still belongs uniquely to the requesting project and is not disabled/deleting.

Only active rows are included in generated Caddy routes. Route rebuild remains validation-first and atomic: write temporary config, run `caddy validate`, replace config, then signal Caddy. Any failure retains the previous valid config and database state is not reported active.

### API and authorization

Add project-owned API operations to list/add/check/set-primary/delete custom domains. Every mutation calls the existing project ownership check and derives `user_id` from the database, never from client input. Normalize using IDNA and reject IP literals, URLs, ports, wildcards, reserved platform names/suffixes, internal/special-use names, malformed labels, and domains within `zawertun.com`. A unique database constraint prevents cross-user reclaims. Apply a stricter per-route rate limit in addition to the existing global limiter.

Create operations serialize on a global quota lock and refresh the actual Cloudflare hostname list immediately before creating. Count every Custom Hostname in the zone, including unmanaged/external rows, plus locally reserved pending creates. Enforce both maximum two per user and a configurable platform limit whose hard maximum is 90. If Cloudflare is unreachable, over limit, or count is uncertain, reject creation without a chargeable API call. Admin can adjust the internal limit up to 90, never trigger billing.

Delete/disable first removes the domain from the Caddy active route set, persists disabled/deleting state, and only then asks Cloudflare to delete the Custom Hostname/certificate. On API failure keep it unroutable and retry deletion; never reassign it to another project. Record user/admin actions in existing `audit_logs`.

Admin APIs show hostname, owner, project, Cloudflare status, SSL status, DNS state, sanitized error, last check, and platform/Cloudflare counts. Admin disable/delete actions are separately authorized and confirmed.

### Frontend

Add the Polish `Domeny` project tab using the existing tabs, panels, API helper, modals, and toast conventions. Show the default `<slug>.zawertun.com`, custom hostnames, distinct validation/SSL/DNS states, DNS records with copy buttons, refresh, set-primary, and confirmed delete. Add a concise Polish guide for CNAME and apex ALIAS/ANAME/flattening limits; do not promise Cloudflare Apex Proxying because it is a paid Enterprise add-on. Keep layout responsive and keyboard accessible.

Add `Administracja → Domeny`, showing the global hostname count and configurable limit (hard-clamped to 90), owner/project relations, DNS/SSL state, last sanitized error, and disable/delete actions. Reuse existing admin layout and never treat hidden controls as authorization.

## Verification

- Unit tests cover normalization/IDNA, reserved/private names, ownership, per-user/global limit, total Cloudflare count, DNS rebinding, readiness conditions, primary uniqueness, and disable/delete failures.
- Cloudflare client tests use a fake transport for create/get/delete, fallback, permission/401, 429, timeout, 5xx, malformed responses, and TLS-pending states.
- API tests prove cross-project/cross-user access is rejected, duplicate domains conflict, Cloudflare outage fails closed, and pending/disabled/deleting domains never enter Caddy routing.
- Caddy integration runs in an isolated test configuration: exact active custom Host routes to only its project; pending, removed, unverified, and spoofed unknown Host values get 404.
- Run existing backend tests, TypeScript check, frontend build/tests, and Compose config validation. Do not run load tests or change production services as part of unit testing.
- A real end-to-end Cloudflare/Tunnel/TLS test requires an explicitly authorized hostname owned by the user. Do not use an arbitrary hostname or any live user domain without that authorization.

## Deployment gates

1. Resolve Cloudflare for SaaS enrollment/quota for the `zawertun.com` zone. The active Account API Token can read DNS but Custom Hostnames has no quota and the fallback-origin endpoint says SSL for SaaS is unavailable. Do not create or replace tokens as a substitute for enrollment, and do not add billing or enable a paid product.
2. After the user confirms SaaS is enabled on an acceptable plan, read-only verify API permissions, hostname inventory, fallback origin, tunnel target, and DNS before any write.
3. If Cloudflare SaaS is not enabled, stop and ask the user to enable it in the zone dashboard. Do not add billing or enable a paid product.
4. If existing SaaS entries/fallback are present, do not overwrite them without explicit approval.
5. Back up production files/configuration before staging or deployment. Keep route changes disabled until the authorized test hostname passes all activation, SSL, DNS, Caddy, and public HTTPS checks.

## Acceptance criteria

- Existing `*.zawertun.com`, dashboard, phpMyAdmin, Tunnel, and user containers remain operational.
- A project owner can onboard, monitor, choose a primary, and safely remove up to two owned custom domains.
- Only a hostname with verified ownership, valid customer DNS, Cloudflare hostname `active`, and SSL `active` routes to its single owning project; all other Host values return 404.
- The platform never creates more than the configured internal limit and never exceeds its absolute ceiling of 90; no paid Cloudflare action is taken.
- Admins can see and disable any custom-domain route, and audit events are persisted.

## Primary references

- [Cloudflare for SaaS setup and fallback origin](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/getting-started/)
- [Custom Hostnames API](https://developers.cloudflare.com/api/resources/custom_hostnames/)
- [Custom Hostname activation, SSL, and DNS readiness](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/start/common-api-calls/)
- [Cloudflare for SaaS plans and hostname allowance](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/)
