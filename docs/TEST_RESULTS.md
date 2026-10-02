# Local integration test results

2026-09-23T15:32:02.636Z

- PASS: backend/postgres/mariadb/docker/storage health
- PASS: register and login A/B using secure session cookies
- PASS: anonymous and cross-origin mutations rejected
- PASS: A creates PHP hello; B creates Static project
- PASS: cross-user files/logs/database/lifecycle/packages/SFTP/delete rejected
- PASS: invalid and duplicate subdomains rejected
- PASS: path traversal and absolute paths rejected on reads/writes
- PASS: file write/read/rename/delete and binary upload/download
- PASS: container non-root/read-only/no Docker socket/no privileges/RAM/PIDs
- PASS: symlink cannot read outside project
- PASS: Host header reverse proxy serves PHP hello
- PASS: stop/start/restart and own logs
- PASS: MariaDB own DDL/DML allowed; foreign DB/mysql schema/global CREATE denied
- PASS: shared phpMyAdmin login page
- PASS: terminal ownership and Origin enforcement
- PASS: Web Terminal runs uid1000 in project without Docker socket
- PASS: actual SFTP key login and chroot escape rejection
- PASS: kernel-enforced disk limit applies to container writes
- PASS: project cannot connect to host SSH via bridge gateway
- PASS: project deletion removes container/database and preserves archived data
- PASS: logout revokes server session
