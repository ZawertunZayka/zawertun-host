# Immutable source release packaging — 2026-12-04

Create/verify only, not extraction, installation or deployment. Python standard library, Git object reads with inherited GIT_* selectors/config/trace removed. Format1: canonical sorted USTAR+single gzip(mtime0), full commit, exact file path/size/mode/SHA256 manifest. Executable Git modes preserved. Workingcopy/untracked files, live environment/state, dependencies/caches/tests/oldversions are excluded.

The verifier walks fixed512-byte headers before any extension payload read; PAX/GNU/sparse/links/special entries fail immediately. It bounds compressed/decompressed size, manifest, file sizes/count, paths and padding, rejects duplicates, traversal, missing/extra/tampered/trailing data, and streams file hashes. Expected archive SHA-256 from a trusted source authenticates the intended bytes; the self-declared commit/hash manifest alone does not authenticate a publisher.

13 offline tests use private temporary Git fixtures, including deterministic output/executable bits, ignored dirty/untracked/env/state, malformed manifests/headers/links, altered payload, duplicate/trailing gzip/tar, resource bounds, inherited Git environment and a64MiB-declared extension rejected without reading its body. Full Python suite67 tests passed. CI also creates/verifies the actual repository source package.

```sh
python3 -m unittest discover -s tests -p test_release_package.py
python3 scripts/release-package.py create --repo . --ref HEAD --output /trusted/new-export/source.tar.gz
python3 scripts/release-package.py verify /trusted/new-export/source.tar.gz --expected-commit FULL_COMMIT --expected-sha256 TRUSTED_SHA256
```

These tests do not prove installed release provenance, image build reproducibility, clean-host install, application update/rollback or backup restore. No production state or secrets were copied.
