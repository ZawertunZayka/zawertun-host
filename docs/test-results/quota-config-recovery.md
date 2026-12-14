# Offline quota configuration recovery

[Image and configuration run](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49285478963)
at 8f8765f passed. The hosted Linux fixture used a real offline ext4 image and
a retained source. A child exited just after the environment rename during
forward publication and just after the policy rename during reversal. Another
process resumed each operation and compared both files byte for byte.
The batch fence stayed present through image rollback. This fixture supplied
declared SQL data.

[PostgreSQL job](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49285733848/job/151639779194)
at 6a67fd6 passed. The disposable schema held two allocated owners with three
projects and a third owner with an approved reservation. Making the final
owner stale aborted the batch without committing earlier changes or audit
markers. Retry and reverse replay passed. The Python validator consumed the
actual SQL summary and measured 1536 MiB of logical commitments. The root
inventory in this test came from the fixture.

Run the Python unit cases with
`python3 -m unittest discover -s tests -p '*quota*.py'`.
The GitHub workflow runs accountQuotaReconcile in its disposable PostgreSQL
matrix and the hosted filesystem checks in rust-docker-adoption.

Neither run exercised a full host reboot or an automatic release of maintenance
mode. No production service was restarted. Do not infer request throughput or
physical disk performance from these checks.

## Combined recovery test

[Hosted run at 61710af](https://github.com/ZawertunZayka/zawertun-host/actions/runs/49287938600/job/151647487402)
passed with one real ext4 pool and two project UIDs. The disposable PostgreSQL
cluster used a private Unix socket without TCP. SQL reconciliation consumed the
original manifest and produced committed evidence for the configuration test.
After both interrupted renames and resumes, a new Node process reopened the
restarted database, checked the exact replay output, reversed SQL and retried
rollback before image reversal. The storage marker remained in place.
This covers process and database restart, not a host reboot.
