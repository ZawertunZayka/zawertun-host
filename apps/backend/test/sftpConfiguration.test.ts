import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sftpPublicKey,SftpConfigurationStore,restoredSftpKey} from '../src/sftpConfiguration.js';

test('SFTP public key canonicalizes paste boundaries but rejects embedded controls and unsupported formats',()=>{
 for(const prefix of ['ssh-ed25519','ssh-rsa','ecdsa-sha2-nistp256'])assert.equal(sftpPublicKey.parse(`  ${prefix} AAAA school key\n`),`${prefix} AAAA school key`);
 for(const key of ['','sk-ssh-ed25519@openssh.com AAAA','ssh-ed25519 AAAA\nssh-rsa BBBB','ssh-ed25519 AAAA\rcomment','ssh-ed25519 AAAA\tcomment','ssh-ed25519 AAAA \0comment','ssh-ed25519 AAAA \x7fcomment','ssh-ed25519 AAAA \u0085comment','ssh-ed25519 '+ 'A'.repeat(2000)])assert.equal(sftpPublicKey.safeParse(key).success,false);
});
test('invalid configuration fails before SQL and does not include supplied key data in errors',async()=>{
 let queries=0;const sql:any={begin:()=>{queries++;throw new Error('unexpected SQL')}};
 const store=new SftpConfigurationStore(sql),id='123e4567-e89b-42d3-a456-426614174000';
 const key='PRIVATE-INPUT-MUST-NOT-BE-LOGGED';
 await assert.rejects(store.begin(id,id,key,'sha256:'+'a'.repeat(64),'zawertun-sftp',{networkId:'b'.repeat(64)}),(error:any)=>error.statusCode===400&&!error.message.includes(key));
 await assert.rejects(store.complete(id,id,'bad','bad' as any),(error:any)=>error.statusCode===400);
 assert.equal(queries,0);
});

test('driver failures discard raw cause, details and parameters that may contain key data',async()=>{
 const raw='PRIVATE KEY INPUT';const sql:any={begin:async()=>{throw Object.assign(new Error(raw),{detail:raw,parameters:[raw]})}};
 const store=new SftpConfigurationStore(sql),id='123e4567-e89b-42d3-a456-426614174000';
 await assert.rejects(store.begin(id,id,'ssh-ed25519 AAAA','sha256:'+'a'.repeat(64),'zawertun-sftp',{networkId:'b'.repeat(64)}),(e:any)=>e.code==='SFTP_CONFIGURATION_PERSISTENCE_UNCERTAIN'&&!String(e.stack).includes(raw)&&e.detail===undefined&&e.parameters===undefined&&e.cause===undefined);
});


test('restore prefers persisted approval and rejects mismatched manifest, ownership, port or uncertain state',()=>{
 const project={id:'123e4567-e89b-42d3-a456-426614174000',user_id:'223e4567-e89b-42d3-a456-426614174000',sftp_port:22222};
 const key='ssh-ed25519 AAAA fixture';
 const saved={owner_id:project.user_id,state:'applied',applied_public_key:key,port:22222};
 assert.equal(restoredSftpKey(project,key+'\n',saved),key);
 assert.equal(restoredSftpKey(project,key),key,'operator-validated legacy snapshots remain supported');
 for(const row of [{...saved,state:'pending'},{...saved,state:'uncertain'},{...saved,owner_id:project.id},{...saved,port:22223},{...saved,applied_public_key:'ssh-ed25519 BBBB private-fixture'}]){
  assert.throws(()=>restoredSftpKey(project,key,row),(error:any)=>error.code==='SFTP_CONFIGURATION_RESTORE_MISMATCH'&&!error.message.includes(key)&&!error.message.includes('private-fixture'));
 }
});
