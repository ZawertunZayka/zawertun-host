# Net2FTP source artifact audit

- Upstream archive: `https://www.net2ftp.com/download/net2ftp_v1.4.zip`
- Release: 1.4b (application source identifies the 1.4b distribution; much of the code dates to 2021)
- SHA-256: `5bce714d5d189f3a533bc5bab52ddea4e7fb5b792e1777b29e27fa34f54d0a12`
- The source is not vendored or executed during verification. The build must verify this exact digest before extracting it.

## Audit findings

- SFTP transport uses bundled phpseclib 3 and calls `SFTP::login($username, $password)`. No private-key authentication path was found in the SFTP connection code, so this requires an additional locked SFTP-only account in the selected project's existing SFTP jail.
- `settings_authorizations.inc.php` defaults `allowed_ftpservers` and `allowed_ftpserverport` to `ALL`. The integration must replace these with a fixed project-local target and port, and disable all alternate protocols. Network isolation remains a second boundary.
- The upstream unzip handler checks for literal `../` and `..\\` before extracting, but legacy archive libraries and path handling are not sufficient evidence against absolute paths, symlinks, malformed archives, or resource exhaustion. Archive extraction stays disabled in the MVP.
- `index.php` and multiple modules emit inline JavaScript, use popup windows, and use inline event handlers. A strict iframe CSP with no `unsafe-inline`, combined with `sandbox` without `allow-same-origin` or popups, is a compatibility gate. Do not weaken browser isolation to accommodate this source; patch or disable incompatible features and prove a working flow before enabling it.
- The application accepts server and port request parameters. The source-level allowlist alone is not a network boundary; the container must have access only to the SFTP service for the same project.
- Uploaded file editing/management is inherently privileged for the selected project but remains confined by the per-project SFTP chroot and container network.

## Security decision

As of 1 December 2026, the application is disabled by default behind `NET2FTP_ENABLED=false`. An explicit disposable-test flag is required to enable it. Actual AlmaLinux 9.9 SELinux Enforcing image tests verified the internal SFTP transport and read-only filesystems. Full browser form acceptance remains blocked by sandboxed opaque-origin requests omitting the platform Strict session cookie, and by the absence of an independent CSRF proof in automatic login. The primary panel file manager and native SFTP remain available.

The artifact is pinned for reproducibility, not declared safe by checksum. Only a hardened, project-scoped build with extraction disabled and browser/network isolation proven in disposable tests may be used. A failure of the sandbox/CSP compatibility gate blocks release.

Known public advisory (for earlier versions only; not proof about 1.4b): [Synacktiv Net2FTP advisory](https://www.synacktiv.com/sites/default/files/2023-06/synacktiv-net2ftp-rce_0.pdf).

## Disposable standalone client, 2026-12-20

The original archive and digest are unchanged. During the image build,
`prepare.php` checks the pinned source before correcting the SFTP upload
mode and converting Polish strings to UTF-8. The standalone client uses
the original PHP modules and a restricted form adapter. The security
decision above still applies. See [the test and its limits](../../docs/NET2FTP.md).
