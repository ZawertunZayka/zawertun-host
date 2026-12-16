"""Isolated Ubuntu smoke test. Uses only newly created data under /run."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import uuid

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from quota_pg_worker import DATA, KIT, cluster, execute, postgres, verify_kit, workspace


def inputs():
    owner, generation, project, other, batch, tx, reverse, target = [str(uuid.uuid4()) for _ in range(8)]
    def compact(value):
        return json.dumps(value, separators=(',',':'))
    manifest = compact(dict(owner=owner, generation=generation, quota_mib=1200, state='ready',
                            projects={project:dict(uid=23001,state='ready'),other:dict(uid=23002,state='ready')}))
    item = dict(owner=owner,transaction=tx,rollbackTransaction=reverse,
                sourceGeneration=generation,targetGeneration=target,sourceQuotaMb=1200,targetQuotaMb=512,
                sourceManifestRaw=manifest,sourceManifestSha256=hashlib.sha256(manifest.encode()).hexdigest())
    raw = compact(dict(format='quota-inputs-v1',batch=batch,database='postgres',
                       sourceConfigSha256='a'*64,plans=[item],existing=[])).encode()
    sql = (KIT/'schema.sql').read_bytes()+f"""
    INSERT INTO users(id,max_projects) VALUES ('{owner}',2);
    INSERT INTO projects(id,user_id,runtime_uid,status,storage_mb,runtime,execution_mode)
    VALUES ('{project}','{owner}',23001,'running',1200,'static','static'),
           ('{other}','{owner}',23002,'running',1200,'php','docker');
    """.encode()
    return sql,raw


def trial(kit_sha):
    verify_kit(kit_sha)
    sql,raw = inputs()
    with workspace() as (path,sockets):
        data = path/'trial'
        data.mkdir(mode=0o700)
        os.chown(data,70,70)
        postgres(data,sockets,['initdb','-D',DATA,'-U','zawertun','-E','UTF8','--no-locale',
                               '--auth-local=trust','--auth-host=reject'])
        print('initialized',flush=True)
        def query(payload):
            return postgres(data,sockets,['psql','-XAtq','-v','ON_ERROR_STOP=1','-h','/run/pg',
                                         '-U','zawertun','-d','postgres'],payload=payload).strip()
        def run(*args):
            return execute(sockets,'postgres',*args)
        inventory = b"SELECT string_agg(storage_mb::text, ',' ORDER BY id) FROM projects;"
        with cluster(data,sockets):
            query(sql)
            if query(inventory)!=b'1200,1200':
                raise ValueError('Fixture setup failed')
            plan=run('prepare',raw)
            if len(run('verify-source',plan))!=64:
                raise ValueError('Missing source proof')
        print('prepared',flush=True)
        with cluster(data,sockets):
            summary=run('apply',plan)
            if run('apply',plan)!=summary or query(inventory)!=b'512,512':
                raise ValueError('Apply/replay failed')
        print('applied',flush=True)
        with cluster(data,sockets):
            if len(run('verify-apply',plan,summary))!=64 or run('rollback',plan,summary)!=b'rolled_back':
                raise ValueError('Rollback failed')
        with cluster(data,sockets):
            if len(run('verify-rollback',plan,summary))!=64 or query(inventory)!=b'1200,1200':
                raise ValueError('Recovery verification failed')
        verify_kit(kit_sha)
        # Only the fresh trial cluster, after a confirmed clean shutdown.
        shutil.rmtree(data)
        print('verified two synthetic projects, replay, rollback, four clean database shutdowns')


if __name__ == '__main__':
    trial(sys.argv[1])
