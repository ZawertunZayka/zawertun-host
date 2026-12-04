# Physical server read-only baseline — 2026-12-04

Read-only SSH inspection after authorization to work on the server. No service restart, installation, experimental runtime, network/firewall/SSH/Tailscale/Tunnel change, disk modification, user-file access or secret/environment dump was performed.

| Property | Observed snapshot |
|---|---|
| OS | Ubuntu26.04.1 LTS |
| Kernel |7.0.0-44-generic|
| CPU | Intel Core i5-4440 @3.10GHz,4 logical CPUs |
| RAM |13336MiB total,969MiB used,12367MiB available at sample |
| Swap |4095MiB total,1MiB used at sample |
| Physical disk | WDC WD5000LPCX-2,465.8GiB,rotational |
| Root filesystem capacity |458GiB total,63GiB used,372GiB available |
| Docker |29.10.1,cgroups v2,4 CPUs,13983907840bytes RAM reported |
| Security options | AppArmor/default,builtin seccomp,cgroup namespace |
| Containers |9 total,8 running at sample |

Known backend/runtime/PostgreSQL/MariaDB/Caddy containers were running. AppArmor module parameter was Y; individual production policy enforcement and firewall isolation were not audited by this snapshot. No conclusion about Tunnel health follows from container naming.

`/opt/zawertun-host` is not a Git working tree. Its currently deployed commit cannot be inferred from local rust-core or the GitHub CI result. Before deployment, identify the installed release contents/image IDs, take a protected backup and prepare rollback without replacing user data or secrets.

These are idle point-in-time observations, not peak memory estimates, load tests, disk benchmarks or a300-site capacity result. The Docker adoption proof was obtained in a separate disposable GitHub-hosted Ubuntu24.04 VM, not on this physical server. Addresses, credentials, personal data and environment contents are intentionally omitted.
