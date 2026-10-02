#!/usr/bin/env python3
"""Development-only deployment sync; preserves live configuration and secrets."""
import pathlib,shutil
src=pathlib.Path('/root/zawertun-host');dst=pathlib.Path('/opt/zawertun-host')
for p in src.rglob('*'):
 if any(x in p.parts for x in ['node_modules','dist','__pycache__','.git']) or p.name.startswith('.env') and p.name!='.env.example' or p.name.startswith('sftp_test_key'):continue
 rel=p.relative_to(src);target=dst/rel
 if str(rel)=='infra/caddy/Caddyfile' and target.exists():continue
 if p.is_dir():target.mkdir(parents=True,exist_ok=True)
 elif p.is_file():shutil.copy2(p,target)
