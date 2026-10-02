# Net2FTP integration status

Net2FTP has been deployed on 2026-09-29. The dashboard button starts it on demand for a running PHP Docker project. It uses project-scoped SFTP credentials, limited isolated containers, and an authenticated Caddy route.

The backend TypeScript check and frontend typecheck/build pass. Production backend and Caddy images were rebuilt and restarted; PostgreSQL, MariaDB, Cloudflare Tunnel, SSH, firewall, DNS, and existing project containers were left running. Public dashboard and health endpoint returned healthy responses, and the existing `test.zawertun.com` route returned 200.

## Security model and use

Open a running PHP Docker project's SFTP tab and select **Otwórz Net2FTP**. Static projects and PHP projects without a project container cannot use it. The SFTP helper accesses only that project's `/files` mount, has no host port, and is attached only to the project's internal network. The app and gateway have resource limits and no Docker socket or host filesystem mount.

Legacy inline scripts and event handlers are permitted by per-response CSP hashes and `unsafe-hashes`; `unsafe-inline` and `unsafe-eval` are absent. The iframe sandbox does not grant `allow-same-origin`, popups, or top navigation. Containers are created only after an authorized user's click, so the first real PHP project flow remains to be exercised by the owner.
