#!/usr/bin/env python3
import pathlib,secrets,os
root=pathlib.Path(__file__).resolve().parents[1]
s=(root/'.env.example').read_text()
for name in ['PG_PASSWORD','MYSQL_ROOT_PASSWORD','ENCRYPTION_KEY']:
 s=s.replace(name+'=\n',name+'='+secrets.token_hex(32)+'\n')
fd=os.open(root/'.env',os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
with os.fdopen(fd,'w') as f:f.write(s)
print('.env created with random secrets; existing files never overwritten')
