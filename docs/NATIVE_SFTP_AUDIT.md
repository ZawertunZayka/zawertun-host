# Read-only native SFTP policy audit

The existing zawertun-runtime-inspector executable now has an explicit one-shot mode. It is not a runtime writer, migration, repair command, authorization endpoint, complete fleet audit or host-attestation tool. Normal two-socket inspector invocation remains compatible.

Build using the repository-pinned Rust toolchain:

```sh
cargo +1.99.1 build --locked --release --manifest-path rust/Cargo.toml -p zawertun-runtime-inspector
```

Supply trusted private configuration without putting values in command arguments or logs:

| Variable | Meaning |
| --- | --- |
| ZAWERTUN_AUDIT_DATABASE_URL | Operator PostgreSQL connection; use a read-only role with SELECT on projects/users/project_sftp_configuration |
| ZAWERTUN_AUDIT_SFTP_IMAGE_ID | Independently approved immutable sha256 image ID; never copy it from a container being audited |
| ZAWERTUN_AUDIT_APPARMOR_PROFILE | Independently configured expected profile; unconfined rejected |
| ZAWERTUN_AUDIT_PROJECTS_ROOT | Approved absolute project storage root |
| ZAWERTUN_AUDIT_SECRETS_ROOT | Approved separate net2ftp secrets root |

Then, only in the intended isolated/operator environment:

```sh
ZAWERTUN_EXPERIMENTAL_RUNTIME=1 rust/target/release/zawertun-runtime-inspector --audit-native-sftp /var/run/docker.sock
```

No .env file is automatically loaded. Connection URLs and keys are not printed. SQLx statement logging is disabled. PostgreSQL pool has at most2 connections, acquisition timeout3s, connection timeout5s; snapshot is read-only/repeatable-read with query/lock timeouts5s/3s and at most300 rows plus one overflow row. The complete command has a180s deadline. Docker requests are read-only and bounded by existing discovery limits. Invalid/missing policy aborts; there is no legacy Env import or pending-operation expiry.

Expected image Env/Entrypoint/Cmd are inspected through the independently approved immutable image; PUBLIC_KEY is merged from PostgreSQL. Container policy, local key-volume metadata, native network flags/options and exact running endpoint membership use existing validators. A second full discovery checks native inspect/volume/network changes, and a fresh DB snapshot compares all fields, including generation/owner/status/key/pins. Stable repeated observations do not prove exclusive ownership or eliminate races with live writers.

Successful output has only counts and writer_ready=false host_attestation=false. A currently running companion of a blocked account or stopped project is rejected. Legacy RestartPolicy=unless-stopped is deliberately rejected; audit never changes it. Native network must be isolated zawertun-sftp with ICC=false and bridge zh-sftp; legacy zawertun-egress is rejected. The AppArmor-only mode cannot infer trusted SELinux per-project MCS labels; RHEL acceptance remains separate and incomplete.

The disposable CI fixture exercises the actual executable with PostgreSQL and Docker: reject legacy restart; explicitly modify only the positively identified fixture container to restart=no; accept that metadata; reject persisted key drift and uncertain policy; preserve actual SSH transfer/key rotation tests. This fixture-only mutation is performed by its test harness, never by the Rust audit. Full fleet adoption, SFTP session leases, PHP/net2ftp policy sources, restart reconciliation, writer handoff, HDD/300-site load and backup/restore remain release gates. Do not enable the Rust writer or alter production on the basis of this diagnostic.

Rollback removes the optional audit invocation or deploys the previous binary. No database migration or data rollback is required. Existing Node broker and default configuration remain unchanged.

## Named-volume metadata representation

The real Docker fixture reports Mode=z for the private named key volume whose Bind mode was omitted. The AppArmor-only diagnostic recognizes this exact daemon representation only when both SELinux labels are empty, alongside all original source/name/local-driver/RW/propagation checks and exact Bind syntax. It never requests a relabel. Explicit :z Bind requests, SELinux profiles or nonempty labels, bind-mount z and other mode combinations remain rejected. See [Docker HostConfig option semantics](https://docs.docker.com/reference/api/engine/version/v1.57/schemas/HostConfig/). This compatibility does not extend the diagnostic to SELinux hosts.

## Dynamic initial port is not adoption-ready

Legacy first provisioning may request a dynamic HostPort and save only the assigned effective port. The audit requires both configured and effective bindings to match the private saved port, and intentionally rejects an unpinned request. Existing key-configuration workflow already reconstructs using the saved port; the disposable test uses that real workflow before positive audit. This is not an automatic production migration or repair. A controlled, independently reconciled reconstruction and quiescence remain necessary before writer handoff.

## Snapshot order

Each discovery independently passes the same strict native policy. The final comparison ignores only ordering of runtime Mounts metadata (known disjoint destinations), retaining all elements and fields. It does not normalize ordered commands, environment or requested bind configuration, and never deduplicates entries. Changing a mount source, writable flag or mode is still drift. Repeated stable metadata remains observational rather than exclusive writer proof.

Validation: code c74d2ec passed both18-job CI runs47685055678/47685060615, including the actual executable with Docker/PostgreSQL and retained SSH tests. Output deliberately remains writer_ready=false host_attestation=false. Only one independently approved image ID is accepted per invocation; mixed image versions are rejected rather than silently trusted.
