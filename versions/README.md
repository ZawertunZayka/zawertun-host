# Historical source snapshots

Sanitized historical source is retained under `snapshots/`. The `retained-backups/` directory preserves unique files previously tracked under `backups/`. Byte-identical duplicates in `backups/` were removed after comparison with retained snapshots. Git history and the pre-audit bundle preserve the original tree.

Historical copies are excluded from application builds, CI source discovery and deployment build contexts. They describe prior implementations and require separate review before reuse. Live data, environment files and private keys belong in protected operator backups.

The local pre-audit Git bundle was verified before changes on branch `production-ready`.
